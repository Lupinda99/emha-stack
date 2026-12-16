// shared/dialog.js: reine Helfer der Rückfrage und der Meldungen (ohne DOM).
//   AX-04  Fragetext über aria-describedby mit dem Dialog verbunden
//   TX-01  kein zweites „Abbrechen“, wenn der Bestätigen-Knopf selbst „Abbrechen …“ heißt
//   AX-08  eine Toast-Funktion: Fehler bleiben bis zum Schließen (role="alert"), Zeichen statt nur Farbe
//   R1     gleiche Meldungen zusammengefasst, höchstens drei, Ablage über der Speichern-Leiste
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { labelFor, cancelLabelFor, confirmMarkup, toastSpec, toastLabel, toastEvictIndex, TOAST_MAX, esc } = require("./dialog.js");

const src = fs.readFileSync(path.join(__dirname, "dialog.js"), "utf8");
const shell = fs.readFileSync(path.join(__dirname, "app-shell.js"), "utf8");

test("Knopfwort aus dem Fragetext wie bisher", () => {
  assert.equal(labelFor("Gerät „PC-1“ löschen?"), "Löschen");
  assert.equal(labelFor("Ticket in den Papierkorb legen?"), "In den Papierkorb");
  assert.equal(labelFor("Weiter?"), "Bestätigen");
});

test("TX-01: Bestätigen heißt „Abbrechen …“ → der Abbruch heißt „Zurück“; ein eigenes cancelLabel gewinnt", () => {
  assert.equal(cancelLabelFor("Abbrechen"), "Zurück");
  assert.equal(cancelLabelFor("Befehl abbrechen"), "Abbrechen", "nur am Anfang: „Befehl abbrechen“ ist eindeutig");
  assert.equal(cancelLabelFor("abbrechen und schließen"), "Zurück");
  assert.equal(cancelLabelFor("Abbrechen", { cancelLabel: "Weiterlaufen lassen" }), "Weiterlaufen lassen");
  assert.equal(cancelLabelFor("Löschen"), "Abbrechen");
  const m = confirmMarkup("Laufenden Befehl abbrechen?", { confirmLabel: "Abbrechen" });
  const labels = [...m.html.matchAll(/data-act="(no|yes)">([^<]*)</g)].map((x) => x[2]);
  assert.deepEqual(labels, ["Zurück", "Abbrechen"]);
});

test("AX-04: der Fragetext hat eine id, openModal verbindet ihn per aria-describedby", () => {
  const m = confirmMarkup("Kunde „A & B“ löschen?", {});
  assert.match(m.html, /<p class="stack-modal-text" id="stack-modal-\d+-text">Kunde „A &amp; B“ löschen\?<\/p>/);
  assert.match(m.html, /<h2 id="stack-modal-\d+-title">Bitte bestätigen<\/h2>/);
  assert.equal(m.danger, true);
  assert.match(src, /card\.setAttribute\("aria-describedby", text\.id\)/);
  assert.match(src, /card\.setAttribute\("aria-labelledby", title\.id\)/);
  // zwei Rückfragen nacheinander bekommen verschiedene ids
  const a = confirmMarkup("x?").html.match(/id="(stack-modal-\d+)-text"/)[1];
  const b = confirmMarkup("x?").html.match(/id="(stack-modal-\d+)-text"/)[1];
  assert.notEqual(a, b);
});

test("esc: Text wird für Inhalt und Attribut entschärft", () => {
  assert.equal(esc(`<b a="1">&</b>`), "&lt;b a=&quot;1&quot;&gt;&amp;&lt;/b&gt;");
  assert.equal(esc(null), "");
});

test("AX-08: Fehler bleiben stehen und gehen an role=alert; die übrigen laufen ab und tragen ein Zeichen", () => {
  assert.deepEqual(toastSpec("danger"), { cls: "toast-danger", sign: "✕ ", persist: true, ms: 0, live: "alert" });
  assert.equal(toastSpec("error").persist, true);
  for (const v of ["warn", "info", "ok", undefined]) {
    const s = toastSpec(v);
    assert.equal(s.persist, false, `${v}`);
    assert.ok(s.ms >= 5000, `${v}: mindestens 5 s`);
    assert.equal(s.live, "status");
  }
  assert.equal(toastSpec("warn").sign, "! ");
  assert.equal(toastSpec().sign, "✓ ", "Erfolg trägt ein Zeichen, nicht nur den grünen Rand");
});

test("AX-08: Schließen-Knopf mit Namen, Pause bei Zeiger und Fokus, stackShell.toast leitet weiter", () => {
  assert.match(src, /setAttribute\("aria-label", "Meldung schließen"\)/);
  assert.match(src, /addEventListener\("mouseenter", pause\)/);
  assert.match(src, /addEventListener\("focusin", pause\)/);
  assert.match(src, /setAttribute\("role", "alert"\)/);
  assert.match(src, /toast: \(m, variant\) =>/);
  const fn = shell.slice(shell.indexOf("function toast(message, variant)"), shell.indexOf("function buildNavLink"));
  assert.match(fn, /window\.stackDialog\.toast\(message, variant\)/);
  assert.doesNotMatch(fn, /setTimeout/, "keine zweite Fassung mit eigener Zeit in der Shell");
  assert.doesNotMatch(shell, /toast-region" class="toast-region" role="status"/, "die Ablage ist keine Live-Region mehr");
});

test("R1: gleiche Meldung wird hochgezählt statt neu gestapelt", () => {
  assert.equal(toastLabel("✕ Nicht gespeichert", 1), "✕ Nicht gespeichert");
  assert.equal(toastLabel("✕ Nicht gespeichert", 3), "✕ Nicht gespeichert (3×)");
  // Wiederholung sucht den vorhandenen Toast über Variante + Text und zählt hoch.
  assert.match(src, /toastState\.get\(el\)\.key === key/);
  assert.match(src, /st\.count \+= 1/);
});

test("R1: höchstens drei Toasts; zuerst weicht der älteste vergängliche, sonst der älteste Fehler", () => {
  assert.equal(TOAST_MAX, 3);
  const err = { persist: true }, ok = { persist: false };
  assert.equal(toastEvictIndex([]), -1);
  assert.equal(toastEvictIndex([err, err]), -1, "unter der Grenze weicht niemand");
  assert.equal(toastEvictIndex([err, ok, ok]), 1, "der älteste vergängliche zuerst");
  assert.equal(toastEvictIndex([err, err, err]), 0, "nur Fehler: der älteste Fehler");
  assert.equal(toastEvictIndex([ok, err, err, err], 3), 0);
});

test("R1: die Ablage rückt bei sichtbarer Speichern-Leiste nach oben, auch unter 640 px", () => {
  const css = fs.readFileSync(path.join(__dirname, "tokens.css"), "utf8");
  const rules = css.match(/html:has\(\.save-bar:not\(\[hidden\]\)\) \.toast-region \{[^}]*bottom:[^}]*\}/g) || [];
  assert.equal(rules.length, 2, "eine Regel für breite Schirme, eine im Block unter 640 px");
});
