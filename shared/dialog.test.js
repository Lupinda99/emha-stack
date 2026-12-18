// shared/dialog.js: reine Helfer der Rückfrage und der Meldungen (ohne DOM).
//   AX-04  Fragetext über aria-describedby mit dem Dialog verbunden
//   TX-01  kein zweites „Abbrechen“, wenn der Bestätigen-Knopf selbst „Abbrechen …“ heißt
//   AX-08  eine Toast-Funktion: Fehler bleiben bis zum Schließen (role="alert"), Zeichen statt nur Farbe
//   R1     gleiche Meldungen zusammengefasst, höchstens drei, Ablage über der Speichern-Leiste
//   AX-04  Standardtitel aus dem Knopfwort („Löschen bestätigen“)
//   AX-05  stackDialog.fieldError, AX-06 stackDialog.open, TX-03 friendlyFetchError, TX-14 Ladewort
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { labelFor, titleFor, cancelLabelFor, confirmMarkup, toastSpec, toastLabel, toastEvictIndex, TOAST_MAX, esc, friendlyFetchError, LOADING, loadingHtml } = require("./dialog.js");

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
  assert.match(m.html, /<h2 id="stack-modal-\d+-title">Löschen bestätigen<\/h2>/);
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

test("AX-04: Überschrift der Rückfrage aus dem Knopfwort", () => {
  assert.equal(titleFor("Löschen"), "Löschen bestätigen");
  assert.equal(titleFor("Neu starten"), "Neu starten bestätigen");
  assert.equal(titleFor("Befehl abbrechen"), "Befehl abbrechen bestätigen");
  assert.equal(titleFor("In den Papierkorb"), "In den Papierkorb legen");
  assert.equal(titleFor("In Quarantäne"), "In Quarantäne verschieben");
  for (const raw of ["Bestätigen", "Abbrechen bestätigen", "Weiter", "Verwerfen und wechseln", "Trotzdem speichern", "Ohne Signatur senden", "Ja, senden", "OK", ""]) {
    assert.equal(titleFor(raw), "Bitte bestätigen", raw);
  }
  // Ohne eigenen Titel und ohne eigenes Knopfwort: Überschrift aus dem abgeleiteten Knopfwort.
  assert.match(confirmMarkup("Ticket in den Papierkorb legen?").html, />In den Papierkorb legen<\/h2>/);
  assert.match(confirmMarkup("Weiter?").html, />Bitte bestätigen<\/h2>/);
  assert.match(confirmMarkup("Regel anwenden?", { confirmLabel: "Übernehmen" }).html, />Übernehmen bestätigen<\/h2>/);
  assert.match(confirmMarkup("x?", { title: "Eigener Titel" }).html, />Eigener Titel<\/h2>/);
});

test("AX-06: stackDialog.open — role, aria-modal, Beschriftung, Falle, Hintergrund nur bei Beginn dort, Rückgabe", () => {
  const fn = src.slice(src.indexOf("function open(content, options)"), src.indexOf("function closeAll("));
  assert.match(fn, /setAttribute\("role", o\.role === "alertdialog" \? "alertdialog" : "dialog"\)/);
  assert.match(fn, /setAttribute\("aria-modal", "true"\)/);
  assert.match(fn, /setAttribute\("aria-labelledby", title\.id\)/);
  assert.match(fn, /trap\(card, \{ onClose: \(\) => close\("escape"\), returnFocusTo: opener \}\)/);
  assert.match(fn, /downOnBackdrop = ev\.target === overlay/);
  assert.match(fn, /begun && ev\.target === overlay/);
  assert.match(fn, /overlay\.remove = \(\) =>/, "overlay.remove() der alten Aufrufer schließt richtig");
  assert.match(fn, /trap\(outer\.container/, "der äußere Dialog bekommt seine Falle zurück");
  assert.match(src, /open, closeAll, fieldError, clearFieldError,/);
  // Rückfrage und Eingabe laufen über open(): nur noch eine Stelle baut role="dialog".
  assert.equal((src.match(/role="dialog"/g) || []).length, 0);
  assert.match(src, /function openModal\(html, onCancel\) \{\s*const overlay = open\(html/);
});

test("AX-05: fieldError meldet angesagt, verknüpft und fokussiert; Tippen nimmt die Meldung zurück", () => {
  const fn = src.slice(src.indexOf("function markField("), src.indexOf("function fieldError("));
  assert.match(fn, /setAttribute\("role", "alert"\)/);
  assert.match(fn, /setAttribute\("aria-invalid", "true"\)/);
  assert.match(fn, /describe\(field, line\.id, true\)/);
  const main = src.slice(src.indexOf("function fieldError("), src.indexOf("// --- Verständliche Fehlertexte"));
  assert.match(main, /clearFieldError\(scope\)/, "jede Meldung beginnt mit dem Zurücksetzen");
  assert.match(main, /hideAutoLines\(scope\)/, "die Meldung der Browser-Prüfung weicht");
  assert.match(main, /first\.focus\(\)/);
  // Der invalid-Handler räumt umgekehrt die Server-Meldung weg und verknüpft seine Zeile.
  const inv = src.slice(src.indexOf('document.addEventListener("invalid"'));
  assert.match(inv, /stackDialog\.clearFieldError\(form\)/);
  assert.match(inv, /aria-describedby/);
  assert.match(inv, /data-field-error-for/);
});

test("TX-03: friendlyFetchError — Netz, Neustart, Sitzung, Servertext, Sonstiges", () => {
  const T = friendlyFetchError.TEXT;
  assert.equal(friendlyFetchError(new TypeError("Failed to fetch")), T.network);
  assert.equal(friendlyFetchError(new Error("NetworkError when attempting to fetch resource.")), T.network);
  assert.equal(friendlyFetchError({ name: "AbortError", message: "aborted" }), T.aborted);
  for (const status of [502, 503, 504]) assert.equal(friendlyFetchError(null, { status }, { error: "Bad Gateway" }), T.restart);
  assert.equal(friendlyFetchError(null, { status: 401 }, { error: "unauthorized" }), T.session);
  assert.equal(friendlyFetchError(null, { status: 0, type: "opaqueredirect" }), T.session);
  assert.equal(friendlyFetchError(null, { status: 409 }, { error: "Name ist schon vergeben." }), "Name ist schon vergeben.");
  assert.equal(friendlyFetchError(null, { status: 400 }, { message: "Datum fehlt." }), "Datum fehlt.");
  assert.equal(friendlyFetchError(null, { status: 403 }, {}), T.forbidden);
  assert.equal(friendlyFetchError(null, { status: 404 }), T.notFound);
  assert.equal(friendlyFetchError(null, { status: 413 }), T.tooLarge);
  assert.equal(friendlyFetchError(null, { status: 500 }, { error: "Internal Server Error" }), T.server(500));
  assert.equal(friendlyFetchError(null, { status: 418 }, {}), T.other(418));
  // Error aus einem alten api()-Helfer: „Fehler (502)“ mit .status wird übersetzt, eigene Texte bleiben.
  const old = Object.assign(new Error("Fehler (502)"), { status: 502 });
  assert.equal(friendlyFetchError(old), T.restart);
  const own = Object.assign(new Error("Kunde gesperrt."), { status: 409, data: { error: "Kunde gesperrt." } });
  assert.equal(friendlyFetchError(own), "Kunde gesperrt.");
  assert.equal(friendlyFetchError(new Error("Fehler")), T.network, "nacktes „Fehler“ wird ersetzt");
  assert.equal(friendlyFetchError(new Error("Datei ist leer.")), "Datei ist leer.");
  // Error mit .status ohne .data (customers, emergency): Servertext aus der Nachricht gewinnt.
  assert.equal(friendlyFetchError(Object.assign(new Error("Nur Administratoren dürfen Pläne löschen."), { status: 403 })), "Nur Administratoren dürfen Pläne löschen.");
  assert.equal(friendlyFetchError(Object.assign(new Error("Datei ist größer als 20 MB."), { status: 413 })), "Datei ist größer als 20 MB.");
  assert.equal(friendlyFetchError(Object.assign(new Error("Fehler (403)"), { status: 403 })), T.forbidden, "nichtssagende Nachricht → fester Text");
  assert.equal(friendlyFetchError(Object.assign(new Error("Server weg"), { status: 503 })), T.restart, "502–504 bleiben fest");
  // Programmfehler sind kein Netzfehler.
  const origError = console.error;
  const logged = [];
  console.error = (x) => logged.push(x);
  try {
    assert.equal(friendlyFetchError(new TypeError("Cannot read properties of undefined (reading 'x')")), T.unexpected);
    assert.equal(friendlyFetchError(new ReferenceError("foo is not defined")), T.unexpected);
  } finally {
    console.error = origError;
  }
  assert.equal(logged.length, 2, "Programmfehler landen in der Konsole");
  assert.equal(friendlyFetchError(new TypeError("Load failed")), T.network);
  assert.equal(friendlyFetchError(new TypeError("The network connection was lost.")), T.network);
  assert.equal(friendlyFetchError(new TypeError("fetch failed")), T.network);
  const e = friendlyFetchError.httpError({ status: 503 }, { error: "Service Unavailable" });
  assert.ok(e instanceof Error);
  assert.equal(e.status, 503);
  assert.equal(e.message, T.restart);
  for (const text of [T.network, T.session, T.restart, T.server(500), T.unexpected]) assert.doesNotMatch(text, /^Fehler\b/, "kein nacktes „Fehler“");
});

test("TX-03 Nachzug: bei 502–504 bleibt der eigene JSON-Text der App, sonst der Neustart-Satz", () => {
  const T = friendlyFetchError.TEXT;
  const own = "Das Benutzerverzeichnis ist gerade nicht erreichbar. Bitte später erneut versuchen.";
  assert.equal(friendlyFetchError(null, { status: 502 }, { error: own }), own);
  assert.equal(friendlyFetchError(null, { status: 503 }, { message: "Kein Schlüssel für Geheimnisse eingerichtet." }), "Kein Schlüssel für Geheimnisse eingerichtet.");
  const e = friendlyFetchError.httpError({ status: 504 }, { error: "Versand fehlgeschlagen: Zeitüberschreitung." });
  assert.equal(e.message, "Versand fehlgeschlagen: Zeitüberschreitung.");
  assert.equal(friendlyFetchError(e), e.message, "Error mit .data aus api(): derselbe Text");
  // Proxy: kein Körper, leerer Körper, nichtssagender Text → allgemeiner Satz.
  assert.equal(friendlyFetchError(null, { status: 502 }), T.restart);
  assert.equal(friendlyFetchError(null, { status: 502 }, {}), T.restart);
  assert.equal(friendlyFetchError(null, { status: 504 }, { error: "Gateway Timeout" }), T.restart);
  // Nur der Körper zählt, nicht err.message (alter Helfer mit „Server weg“).
  assert.equal(friendlyFetchError(Object.assign(new Error("Server weg"), { status: 503 })), T.restart);
  // 401 bleibt fest, auch mit eigenem Text.
  assert.equal(friendlyFetchError(null, { status: 401 }, { error: "Bitte anmelden." }), T.session);
});

test("TX-03 Nachzug: Sie-Fassung über <html data-formal> (Endkundenseiten), sonst du", () => {
  const F = friendlyFetchError.TEXT_FORMAL;
  const T = friendlyFetchError.TEXT;
  assert.deepEqual(Object.keys(F).sort(), Object.keys(T).sort(), "gleiche Schlüssel");
  for (const k of Object.keys(F)) {
    const text = typeof F[k] === "function" ? F[k](500) : F[k];
    assert.doesNotMatch(text, /\b(du|dir|dich|dein\w*)\b/i, `${k} ist gesiezt`);
  }
  assert.match(T.session, /Deine/);
  const prev = globalThis.document;
  try {
    let formal = true;
    globalThis.document = { documentElement: { hasAttribute: (n) => n === "data-formal" && formal } };
    assert.equal(friendlyFetchError(null, { status: 401 }), F.session);
    assert.equal(friendlyFetchError(new TypeError("Failed to fetch")), F.network);
    assert.equal(friendlyFetchError(null, { status: 500 }), F.server(500));
    formal = false;
    assert.equal(friendlyFetchError(null, { status: 401 }), T.session, "ohne Attribut wieder du");
  } finally {
    globalThis.document = prev;
  }
});

test("TX-14: ein Ladewort mit echtem Auslassungszeichen", () => {
  assert.equal(LOADING, "Lädt …");
  assert.doesNotMatch(LOADING, /\.\.\./);
  assert.equal(loadingHtml(), '<p class="stack-loading muted" role="status">Lädt …</p>');
  assert.equal(loadingHtml("Suche <läuft>"), '<p class="stack-loading muted" role="status">Suche &lt;läuft&gt;</p>');
  assert.match(src, /root\.stackText = Object\.freeze\(\{ LOADING, loadingHtml, loading: setLoading(?:, duration)? \}\)/);
});

test("SY-09: icons.js steht als eigenes Tag vor dialog.js – kein document.write-Übergang mehr (Nachzug Punkt 9)", () => {
  assert.doesNotMatch(src, /document\.write/);
  assert.doesNotMatch(src, /stroke-width="2"/, "keine eigene Zeichnung mehr in dialog.js");
});

// Design-Welle 3, Punkt 5: Bereichsfehler nennen den Grund statt nur „ist ungültig“.
test("invalidMessage: kleinster/größter Wert, Schrittweite, Länge und Format werden genannt", () => {
  const { invalidMessage } = require("./dialog.js");
  assert.equal(invalidMessage("Menge", { valueMissing: true }, {}), "„Menge“ fehlt.");
  assert.equal(invalidMessage("Menge", { rangeUnderflow: true }, { type: "number", min: "1" }), "„Menge“ muss mindestens 1 sein.");
  assert.equal(invalidMessage("Rabatt", { rangeOverflow: true }, { type: "number", max: "99.5" }), "„Rabatt“ darf höchstens 99,5 sein.");
  assert.equal(invalidMessage("Fällig", { rangeUnderflow: true }, { type: "date", min: "2026-12-17" }), "„Fällig“ muss frühestens 17.12.2026 sein.");
  assert.equal(invalidMessage("Beginn", { rangeOverflow: true }, { type: "datetime-local", max: "2026-12-31T18:00" }), "„Beginn“ darf spätestens 31.12.2026, 18:00 sein.");
  assert.equal(invalidMessage("Menge", { stepMismatch: true }, { type: "number", step: "1" }), "„Menge“ muss eine ganze Zahl sein.");
  assert.equal(invalidMessage("Stunden", { stepMismatch: true }, { type: "number", step: "0.25" }), "„Stunden“ geht nur in Schritten von 0,25.");
  assert.equal(invalidMessage("Takt", { stepMismatch: true }, { type: "number", step: "5", min: "10" }), "„Takt“ geht nur in Schritten von 5 ab 10.");
  // Review W3 shared: Schrittbasis ist min – bei min="0.5" sind 0,5 / 1,5 … gültig, also keine „ganze Zahl“
  assert.equal(invalidMessage("Menge", { stepMismatch: true }, { type: "number", step: "1", min: "0.5" }), "„Menge“ geht nur in Schritten von 1 ab 0,5.");
  assert.equal(invalidMessage("Menge", { stepMismatch: true }, { type: "number", step: "1", min: "2" }), "„Menge“ muss eine ganze Zahl sein.");
  // Zeitfelder: step in Sekunden → Minuten/Stunden, nie „Schritten von 300“
  assert.equal(invalidMessage("Von", { stepMismatch: true }, { type: "time", step: "300" }), "„Von“ geht nur in Schritten von 5 Minuten.");
  assert.equal(invalidMessage("Von", { stepMismatch: true }, { type: "time", step: "3600", min: "08:00" }), "„Von“ geht nur in Schritten von 1 Stunde ab 08:00.");
  assert.equal(invalidMessage("Beginn", { stepMismatch: true }, { type: "datetime-local", step: "900" }), "„Beginn“ geht nur in Schritten von 15 Minuten.");
  assert.equal(invalidMessage("Tag", { stepMismatch: true }, { type: "date", step: "7" }), "„Tag“ geht nur in Schritten von 7 Tagen.");
  assert.equal(invalidMessage("Von", { stepMismatch: true }, { type: "time", step: "abc" }), "„Von“ ist ungültig.");
  assert.equal(invalidMessage("PIN", { tooShort: true }, { minLength: 4, valueLength: 2 }), "„PIN“ braucht mindestens 4 Zeichen (jetzt 2).");
  assert.equal(invalidMessage("Kürzel", { tooLong: true }, { maxLength: 1, valueLength: 3 }), "„Kürzel“ darf höchstens 1 Zeichen lang sein (jetzt 3).");
  assert.equal(invalidMessage("E-Mail", { typeMismatch: true }, { type: "email" }), "„E-Mail“ ist keine gültige E-Mail-Adresse (Form: name@firma.de).");
  assert.equal(invalidMessage("Adresse", { typeMismatch: true }, { type: "url" }), "„Adresse“ braucht eine vollständige Adresse mit https://.");
  assert.equal(invalidMessage("PLZ", { patternMismatch: true }, { title: "fünf Ziffern" }), "„PLZ“: fünf Ziffern.");
  assert.equal(invalidMessage("Menge", { badInput: true }, { type: "number" }), "„Menge“ ist keine Zahl.");
  assert.equal(invalidMessage("Beginn", { badInput: true }, { type: "time" }), "„Beginn“ ist keine gültige Uhrzeit.");
  assert.equal(invalidMessage("Tag", { badInput: true }, { type: "date" }), "„Tag“ ist kein gültiges Datum.");
  assert.equal(invalidMessage("", { rangeUnderflow: true }, { type: "number", min: "0" }), "Die Eingabe muss mindestens 0 sein.");
  // Eigene Meldung der App gewinnt, ohne Grenzwert bleibt der allgemeine Satz.
  assert.equal(invalidMessage("Name", { customError: true }, { validationMessage: "Name ist schon vergeben." }), "Name ist schon vergeben.");
  assert.equal(invalidMessage("Menge", { rangeUnderflow: true }, { type: "number", min: "" }), "„Menge“ ist ungültig.");
  assert.equal(invalidMessage("", { patternMismatch: true }, {}), "Eine Eingabe ist ungültig.");
  // Die Pflichtfeld-Behandlung nutzt den Helfer (keine zweite Fassung der Sätze).
  assert.match(src, /window\.stackDialog\.invalidMessage\(labelOf\(field\), field\.validity, attrs\)/);
});

// Design-Welle 3, Punkt 15 (WB-09): ein Dauer-Formatierer neben dem Ladewort.
test("stackText.duration: Minuten menschenlesbar, genau, leer bei fehlendem Wert", () => {
  const { duration } = require("./dialog.js");
  assert.equal(duration(45), "45 Min.");
  assert.equal(duration(60), "1 Std.");
  assert.equal(duration(90), "1 Std. 30 Min.");
  assert.equal(duration(1440), "1 Tag");
  assert.equal(duration(4320), "3 Tage");
  assert.equal(duration(1500), "1 Tag 1 Std.");
  assert.equal(duration(1441), "1 Tag 1 Min.");
  assert.equal(duration("30"), "30 Min.");
  assert.equal(duration(29.6), "30 Min.");
  for (const leer of [null, undefined, "", 0, -5, "abc", NaN]) assert.equal(duration(leer), "", String(leer));
  assert.match(src, /root\.stackText = Object\.freeze\(\{[^}]*\bduration\b/);
});
