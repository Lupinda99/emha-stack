"use strict";
// Ziel-Apps der Übergabe (Paket P5): know (Neuer Eintrag), tickets (Neues Ticket), labels (Etikett),
// runbooks (Start), share (Neue Freigabe) lesen beim Öffnen die Adresse, befüllen ihr Formular und
// zeigen „Vorbefüllt aus …“. Hier (Repo-Wurzel, ganzes Repo sichtbar) wird geprüft, dass
//   1. die Seite shared/handoff.js und die App-Abbildung VOR app.js lädt,
//   2. app.js beides auch wirklich benutzt (und den Hinweis zeigt),
//   3. jeder Parameter, den der Katalog der App anbietet, in der Abbildung ankommt — kein Katalog
//      verspricht ein Feld, das die Ziel-App ignoriert.
// Die Abbildungen selbst (Query → Felder) testet jede App in ihrem eigenen Testordner.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const H = require(path.join(ROOT, "shared", "handoff.js"));

// Beispielwerte je Parameter und die Wertegruppen, die eine App zusammen braucht (labels: Kunde nur
// zusammen mit Gerät, sonst steht der Kunde allein für nichts).
const SAMPLE = { title: "Beispiel Titel", text: "Beispiel Text", customer: "0b9a5c1e-1111-4222-8333-444455556666", device: "g12", ticket: "1035" };
const GROUPS = { labels: [["title", "text"], ["customer", "device"]] };
const APPS = ["tickets", "know", "labels", "runbooks", "share"];

for (const app of APPS) {
  const pub = path.join(ROOT, app, "public");
  const read = (f) => fs.readFileSync(path.join(pub, f), "utf8");

  test(`${app}: Seite lädt shared/handoff.js und handoff-prefill.js vor app.js`, () => {
    const html = read("index.html");
    const at = (needle) => html.indexOf(needle);
    assert.ok(at('src="/shared/handoff.js"') > 0, "shared/handoff.js fehlt");
    assert.ok(at('src="/handoff-prefill.js"') > 0, "handoff-prefill.js fehlt");
    const appJs = at('src="/app.js');
    assert.ok(appJs > at('src="/shared/handoff.js"'), "shared/handoff.js muss vor app.js stehen");
    assert.ok(appJs > at('src="/handoff-prefill.js"'), "handoff-prefill.js muss vor app.js stehen");
  });

  test(`${app}: app.js liest die Übergabe und zeigt den Hinweis „Vorbefüllt aus …“`, () => {
    const js = read("app.js");
    assert.ok(/stackHandoff\.read\(/.test(js), "app.js liest die Übergabe nicht (stackHandoff.read)");
    assert.ok(/stackHandoffPrefill\.fromHandoff\(/.test(js), "app.js nutzt die Abbildung nicht (fromHandoff)");
    // tickets baut den Hinweis als Text im Dialog (noticeHtml), alle anderen setzen ihn per showNotice.
    const shows = app === "tickets" ? /stackHandoffPrefill\.noticeHtml\(/ : /stackHandoff\.showNotice\(/;
    assert.ok(shows.test(js), "app.js zeigt keinen Hinweis „Vorbefüllt aus …“");
    // Ein Neuladen nach dem Speichern darf das Formular nicht noch einmal vorbefüllt öffnen: die
    // Übergabe-Felder verlassen die Adresse (tickets ersetzt die Adresse ohnehin durch #/tickets…).
    if (app !== "tickets") assert.ok(/stackHandoff\.consume\(\)/.test(js), "app.js nimmt die Übergabe nach dem Anwenden nicht aus der Adresse (stackHandoff.consume)");
  });

  test(`${app}: jeder Parameter des Katalogs kommt in der Abbildung an`, () => {
    const prefill = require(path.join(pub, "handoff-prefill.js"));
    const catalog = require(path.join(ROOT, app, "lib", "assistant-catalog.js"));
    const groups = GROUPS[app] || [];
    const from = { app: "doku", ref: "" };
    const wanted = new Set();
    for (const action of catalog.ACTIONS) {
      // Nur Aktionen, die dieses Formular öffnen (create_*/start_*/print_*); „open_*“ sind Listenansichten.
      if (!/^(create|start|print)_/.test(action.name)) continue;
      for (const p of Object.keys(action.params)) wanted.add(p);
    }
    assert.ok(wanted.size > 0, "keine Formular-Aktion im Katalog");
    for (const p of wanted) {
      const group = groups.find((g) => g.includes(p)) || [p];
      const values = Object.fromEntries(group.map((k) => [k, SAMPLE[k]]));
      const out = prefill.fromHandoff({ from, values });
      assert.ok(out, `${app}: fromHandoff liefert null trotz gültigem from`);
      const json = JSON.stringify(out);
      assert.ok(json.includes(SAMPLE[p]), `${app}: Katalog-Parameter „${p}“ kommt in der Abbildung nicht an (${json})`);
    }
  });
}

test("Die Leseregeln von shared/handoff.js decken jeden Parameter der Kataloge ab", () => {
  const all = new Set();
  for (const app of ["customers", "doku", "tickets", "know", "labels", "runbooks", "share", "status", "pass"]) {
    for (const a of require(path.join(ROOT, app, "lib", "assistant-catalog.js")).ACTIONS) for (const p of Object.keys(a.params)) all.add(p);
  }
  const qs = "?from=doku&" + [...all].map((p) => `${p}=${encodeURIComponent(SAMPLE[p] || "x")}`).join("&");
  const read = H.read(qs, "");
  for (const p of all) assert.ok(p in read.values, `shared/handoff.js liest „${p}“ nicht (Katalog bietet es an)`);
});
