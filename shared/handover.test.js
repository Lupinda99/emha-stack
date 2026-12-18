// Übergabe eines Geheimnisses an Passwörter (shared/handover.js, TX-04): reine Handschlag-Logik ohne Browser –
// Ursprungs-, Quellen- und Nonce-Prüfung, genaue Form, Längen, einmalige Annahme, Zeitgrenzen, Fehlwege.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const H = require("./handover.js");

const DOKU = "https://doku.example.test";
const TICKETS = "https://tickets.example.test";
const PASS = "https://pass.example.test";
const EVIL = "https://doku.example.test.evil.test";
const NONCE = "0123456789abcdef0123456789abcdef";

// Fenster-Attrappe: sammelt postMessage-Aufrufe.
function fakeWin() {
  return { closed: false, sent: [], postMessage(msg, target) { this.sent.push({ msg, target }); } };
}
// Zeitgeber-Attrappe: Zeit läuft nur per tick().
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const jobs = new Map();
  return {
    set(fn, ms) { const id = ++seq; jobs.set(id, { fn, at: now + ms }); return id; },
    clear(id) { jobs.delete(id); },
    every(fn, ms) { const id = ++seq; jobs.set(id, { fn, at: now + ms, every: ms }); return id; },
    clearEvery(id) { jobs.delete(id); },
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...jobs.entries()].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, job] = due;
        now = job.at;
        if (job.every) job.at += job.every;
        else jobs.delete(id);
        job.fn();
      }
      now = end;
    },
    pending() { return jobs.size; },
  };
}
const msg = (data, origin, source) => ({ data, origin, source });
const ready = (extra) => ({ type: H.TYPE, v: H.VERSION, step: "ready", nonce: NONCE, ...extra });
const offer = (extra) => ({ type: H.TYPE, v: H.VERSION, step: "secret", nonce: NONCE, from: "doku", label: "Firewall Admin", value: "s3cr3t!", ...extra });

function opener(overrides) {
  const win = fakeWin();
  const timers = fakeTimers();
  const done = [];
  let revealCalls = 0;
  const s = H.createOpenerSession({
    win, passOrigin: PASS, nonce: NONCE, from: "doku", label: "Firewall Admin", timers,
    reveal: async () => { revealCalls++; return "s3cr3t!"; },
    onDone: (r) => done.push(r),
    ...overrides,
  });
  s.start();
  return { s, win, timers, done, reveals: () => revealCalls };
}

test("Nonce: 32 Hex-Zeichen aus getRandomValues, jedes Mal anders; ohne sicheren Zufall ein Fehler", () => {
  const a = H.makeNonce(crypto.webcrypto);
  const b = H.makeNonce(crypto.webcrypto);
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
  assert.throws(() => H.makeNonce({}));
});

test("Adresse von pass trägt nur Reiter, Nonce und Herkunft – nie den Wert; readTicket prüft beides", () => {
  const url = H.passUrl(PASS, NONCE, "doku");
  assert.equal(url, `${PASS}/#/?werkzeug=secret&uebernahme=${NONCE}&von=doku`);
  const hash = new URL(url).hash;
  assert.deepEqual(H.readTicket(hash), { nonce: NONCE, from: "doku" });
  assert.equal(H.readTicket("#/?werkzeug=secret&uebernahme=kurz&von=doku"), null);
  assert.equal(H.readTicket(`#/?uebernahme=${NONCE}&von=share`), null);
  assert.equal(H.readTicket(`#/?uebernahme=${NONCE.toUpperCase()}&von=doku`), null);
  assert.equal(H.readTicket("#/?werkzeug=secret"), null);
  assert.equal(H.readTicket(`#/?uebernahme=${NONCE}&von=tickets`), null, "tickets hat (noch) keinen Sender – keine erlaubte Herkunft");
  assert.deepEqual(H.SOURCES, ["doku"]);
  assert.equal(H.hashWithoutTicket(hash), "#/?werkzeug=secret");
  assert.equal(H.hashWithoutTicket(`#/?uebernahme=x&von=doku`), "#/");
  assert.equal(H.hashWithoutTicket("#/?werkzeug=checker"), "#/?werkzeug=checker");
});

test("Öffner: „bereit“ zählt nur von pass-Ursprung UND geöffnetem Fenster UND mit eigener Nonce", async () => {
  const o = opener();
  const other = fakeWin();
  assert.equal(await o.s.handle(msg(ready(), EVIL, o.win)), false, "fremder Ursprung");
  assert.equal(await o.s.handle(msg(ready(), DOKU, o.win)), false, "falscher Ursprung");
  assert.equal(await o.s.handle(msg(ready(), PASS, other)), false, "anderes Fenster");
  assert.equal(await o.s.handle(msg(ready({ nonce: "f".repeat(32) }), PASS, o.win)), false, "fremde Nonce");
  assert.equal(await o.s.handle(msg(ready({ extra: 1 }), PASS, o.win)), false, "zusätzliches Feld");
  assert.equal(await o.s.handle(msg(ready({ v: 2 }), PASS, o.win)), false, "andere Version");
  assert.equal(await o.s.handle(msg("ready", PASS, o.win)), false, "keine Form");
  assert.equal(o.reveals(), 0, "nichts abgerufen, solange pass nicht bereit ist");
  assert.equal(o.win.sent.length, 0);
  assert.equal(await o.s.handle(msg(ready(), PASS, o.win)), true);
  assert.equal(o.reveals(), 1);
  assert.equal(o.win.sent.length, 1);
  assert.deepEqual(o.win.sent[0], { msg: offer(), target: PASS }, "Ziel-Ursprung ist pass, nie *");
  assert.deepEqual(o.done, [{ result: "sent" }]);
  assert.equal(o.timers.pending(), 0, "Zeitgeber aufgeräumt");
  assert.equal(await o.s.handle(msg(ready(), PASS, o.win)), false, "zweites „bereit“ bewirkt nichts");
  assert.equal(o.reveals(), 1);
});

test("Öffner: „abgelehnt“ (kein Recht in pass) beendet ohne Abruf; unbekannter Grund wird ignoriert", async () => {
  const o = opener();
  assert.equal(await o.s.handle(msg(ready({ step: "refuse", reason: "frei erfunden" }), PASS, o.win)), false);
  assert.equal(await o.s.handle(msg(ready({ step: "refuse", reason: "no-permission" }), PASS, o.win)), true);
  assert.deepEqual(o.done, [{ result: "refused", reason: "no-permission" }]);
  assert.equal(o.reveals(), 0);
  assert.equal(o.win.sent.length, 0);
});

test("Öffner: Zeitgrenze bis „bereit“ – Abbruch an pass, kein Abruf", () => {
  const o = opener();
  o.timers.tick(H.TIMEOUTS.ready - 1);
  assert.equal(o.done.length, 0);
  o.timers.tick(1);
  assert.deepEqual(o.done, [{ result: "timeout" }]);
  assert.equal(o.reveals(), 0);
  assert.equal(o.win.sent[0].msg.step, "abort");
  assert.equal(o.win.sent[0].msg.reason, "timeout");
  assert.equal(o.win.sent[0].target, PASS);
  assert.equal(o.timers.pending(), 0);
});

test("Öffner: Fenster geschlossen – Abbruch ohne Abruf; geschlossen während des Abrufs – nichts gesendet", async () => {
  const o = opener();
  o.win.closed = true;
  o.timers.tick(H.TIMEOUTS.poll);
  assert.deepEqual(o.done, [{ result: "closed" }]);
  assert.equal(o.reveals(), 0);

  const p = opener({ reveal: async () => { p.win.closed = true; return "s3cr3t!"; } });
  await p.s.handle(msg(ready(), PASS, p.win));
  assert.deepEqual(p.done, [{ result: "closed" }]);
  assert.equal(p.win.sent.length, 0, "der Wert geht nicht an ein geschlossenes Fenster");
});

test("Öffner: Abruf scheitert → Abbruch an pass mit festem Grund; leerer und überlanger Wert werden nicht gesendet", async () => {
  const err = new Error("Zu viele Abrufe.");
  const o = opener({ reveal: async () => { throw err; } });
  await o.s.handle(msg(ready(), PASS, o.win));
  assert.equal(o.done[0].result, "reveal-failed");
  assert.equal(o.done[0].error, err);
  assert.deepEqual(o.win.sent.map((s) => s.msg.reason), ["reveal-failed"]);

  const e = opener({ reveal: async () => "" });
  await e.s.handle(msg(ready(), PASS, e.win));
  assert.deepEqual(e.done, [{ result: "empty" }]);
  assert.deepEqual(e.win.sent.map((s) => s.msg.step + ":" + s.msg.reason), ["abort:empty"]);

  const l = opener({ reveal: async () => "x".repeat(H.LIMITS.value + 1) });
  await l.s.handle(msg(ready(), PASS, l.win));
  assert.deepEqual(l.done, [{ result: "too-long" }]);
  assert.ok(!JSON.stringify(l.win.sent).includes("xxxx"));
});

test("Öffner: Bezeichnung wird auf die Längengrenze gekürzt, nie der Wert", async () => {
  const o = opener({ label: "N".repeat(500) });
  await o.s.handle(msg(ready(), PASS, o.win));
  assert.equal(o.win.sent[0].msg.label.length, H.LIMITS.label);
});

function receiver(overrides) {
  const op = fakeWin();
  const timers = fakeTimers();
  const got = [];
  const ends = [];
  const r = H.createReceiver({
    nonce: NONCE, from: "doku", expectedOrigin: DOKU, allowedOrigins: [DOKU, TICKETS], opener: op, timers,
    onSecret: (s) => got.push(s), onEnd: (k, reason) => ends.push([k, reason]),
    ...overrides,
  });
  return { r, op, timers, got, ends };
}

test("pass: meldet „bereit“ nur an den Ursprung der Herkunft, nie an *", () => {
  const x = receiver();
  x.r.start(true);
  assert.deepEqual(x.op.sent, [{ msg: ready(), target: DOKU }]);
});

test("pass: ohne Recht „abgelehnt“ mit festem Grund, danach keine Annahme", () => {
  const x = receiver();
  x.r.start("no-permission");
  assert.deepEqual(x.op.sent, [{ msg: ready({ step: "refuse", reason: "no-permission" }), target: DOKU }]);
  assert.deepEqual(x.ends, [["refused", "no-permission"]]);
  assert.equal(x.r.handle(msg(offer(), DOKU, x.op)), false);
  const y = receiver();
  y.r.start("irgendwas");
  assert.equal(y.op.sent[0].msg.reason, "unavailable");
});

test("pass: Herkunft außerhalb der Erlaubnisliste oder ohne Öffner → nichts senden, nichts annehmen", () => {
  const x = receiver({ expectedOrigin: EVIL });
  x.r.start(true);
  assert.equal(x.op.sent.length, 0);
  assert.deepEqual(x.ends, [["no-opener", undefined]]);
  const y = receiver({ opener: null });
  y.r.start(true);
  assert.deepEqual(y.ends, [["no-opener", undefined]]);
});

test("pass: Annahme nur mit Ursprung in der Liste UND = Herkunft, Quelle = opener, Nonce, genauer Form", () => {
  const x = receiver();
  x.r.start(true);
  const stranger = fakeWin();
  const bad = [
    msg(offer(), EVIL, x.op),
    msg(offer(), TICKETS, x.op), // erlaubt, aber nicht die Herkunft dieser Übergabe
    msg(offer(), PASS, x.op),
    msg(offer(), DOKU, stranger),
    msg(offer({ nonce: "a".repeat(32) }), DOKU, x.op),
    msg(offer({ from: "tickets" }), DOKU, x.op),
    msg(offer({ value: "" }), DOKU, x.op),
    msg(offer({ value: 42 }), DOKU, x.op),
    msg(offer({ value: "x".repeat(H.LIMITS.value + 1) }), DOKU, x.op),
    msg(offer({ label: "x".repeat(H.LIMITS.label + 1) }), DOKU, x.op),
    msg(offer({ label: null }), DOKU, x.op),
    msg(offer({ html: "<b>" }), DOKU, x.op),
    msg(offer({ type: "andere" }), DOKU, x.op),
    msg([offer()], DOKU, x.op),
    msg(null, DOKU, x.op),
  ];
  for (const ev of bad) assert.equal(x.r.handle(ev), false, JSON.stringify(ev.data) + " von " + ev.origin);
  assert.equal(x.got.length, 0);
  assert.equal(x.r.handle(msg(offer(), DOKU, x.op)), true);
  assert.deepEqual(x.got, [{ value: "s3cr3t!", label: "Firewall Admin", from: "doku" }]);
  assert.equal(x.timers.pending(), 0);
  assert.equal(x.r.handle(msg(offer({ value: "zweiter" }), DOKU, x.op)), false, "genau EINE Annahme");
  assert.equal(x.got.length, 1);
});

test("pass: Abbruch des Öffners beendet das Warten; Zeitgrenze ebenso; vor „bereit“ wird nichts angenommen", () => {
  const x = receiver();
  assert.equal(x.r.handle(msg(offer(), DOKU, x.op)), false, "vor start()");
  x.r.start(true);
  assert.equal(x.r.handle(msg(ready({ step: "abort", reason: "freitext" }), DOKU, x.op)), false);
  assert.equal(x.r.handle(msg(ready({ step: "abort", reason: "reveal-failed" }), DOKU, x.op)), true);
  assert.deepEqual(x.ends, [["aborted", "reveal-failed"]]);

  const y = receiver();
  y.r.start(true);
  y.timers.tick(H.TIMEOUTS.receive);
  assert.deepEqual(y.ends, [["timeout", undefined]]);
  assert.equal(y.r.handle(msg(offer(), DOKU, y.op)), false, "nach der Zeitgrenze nichts mehr");
});

test("Quelltext: kein \"*\" als Ziel, kein Speicher, kein window.name, kein Log, keine Zwischenablage", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "handover.js"), "utf8");
  const code = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  assert.ok(!/postMessage\([^)]*["']\*["']/.test(code));
  assert.ok(!/localStorage|sessionStorage|document\.cookie|BroadcastChannel|\.name\s*=|console\.|clipboard/.test(code));
  assert.ok(!/noopener/.test(code.replace(/OHNE „noopener“/g, "")));
});

// --- Browser-Anbindung (receive/shareToPass) mit Attrappen auf globalThis (Sicherheitsreview TX-04) ---------------
function fakeTarget() {
  const ls = new Set();
  return {
    add: (_type, fn) => ls.add(fn),
    remove: (_type, fn) => ls.delete(fn),
    dispatch: (ev) => Promise.all([...ls].map((fn) => fn(ev))),
    size: () => ls.size,
  };
}
async function withGlobals(g, fn) {
  const saved = {};
  for (const k of Object.keys(g)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    globalThis[k] = g[k];
  }
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(g)) {
      if (saved[k]) Object.defineProperty(globalThis, k, saved[k]);
      else delete globalThis[k];
    }
  }
}
const fakeStack = { url: (s) => `https://${s}.example.test`, appName: (s) => (s === "doku" ? "Dokumentation" : s) };
const tick = () => new Promise((r) => setImmediate(r));

test("pass: Name ohne Steuer- und Richtungszeichen (kein optisch umgedrehter Hinweis)", () => {
  const x = receiver();
  x.r.start(true);
  assert.equal(x.r.handle(msg(offer({ label: "\u202eFirewall\u0000 Admin\u2066" }), DOKU, x.op)), true);
  assert.equal(x.got[0].label, "Firewall Admin");
});

test("Browser, pass: receive() säubert die Adresse, meldet nur an doku, nimmt genau eine Nachricht an und löst den Öffner", async () => {
  const t = fakeTarget();
  const op = fakeWin();
  const replaced = [];
  const got = [];
  await withGlobals({
    location: { hash: `#/?werkzeug=secret&uebernahme=${NONCE}&von=doku`, pathname: "/", search: "" },
    history: { state: null, replaceState: (_s, _t, url) => replaced.push(url) },
    opener: op, stack: fakeStack, addEventListener: t.add, removeEventListener: t.remove,
  }, async () => {
    assert.ok(H.receive({ checkPermission: async () => true, onSecret: (s) => got.push(s) }));
    assert.deepEqual(replaced, ["#/?werkzeug=secret"], "Nonce und Herkunft sofort aus der Adresse");
    await tick();
    assert.deepEqual(op.sent, [{ msg: ready(), target: DOKU }]);
    for (const origin of [EVIL, PASS, "http://doku.example.test", "https://doku.example.test:8443", "https://sites.example.test", "null"]) {
      await t.dispatch(msg(offer(), origin, op));
    }
    await t.dispatch(msg(offer(), DOKU, fakeWin()));
    assert.equal(got.length, 0, "nur exakt der doku-Ursprung und der Öffner");
    await t.dispatch(msg(offer(), DOKU, op));
    assert.deepEqual(got, [{ value: "s3cr3t!", label: "Firewall Admin", from: "doku", fromName: "Dokumentation" }]);
    assert.equal(globalThis.opener, null, "Verbindung zum Öffner gelöst");
    assert.equal(t.size(), 0, "Hörer entfernt");
  });
});

test("Browser, pass: von einer fremden Seite geöffnet (Öffner ≠ doku) oder ohne Öffner → nichts angenommen", async () => {
  for (const op of [null, fakeWin()]) {
    const t = fakeTarget();
    const ends = [];
    const got = [];
    await withGlobals({
      location: { hash: `#/?werkzeug=secret&uebernahme=${NONCE}&von=doku`, pathname: "/", search: "" },
      history: { state: null, replaceState: () => {} },
      opener: op, stack: fakeStack, addEventListener: t.add, removeEventListener: t.remove,
    }, async () => {
      H.receive({ checkPermission: async () => true, onSecret: (s) => got.push(s), onEnd: (k) => ends.push(k) });
      await tick();
      // Ein fremder Öffner bekommt „bereit“ nur mit targetOrigin = doku – der Browser stellt es ihm nicht zu.
      if (op) assert.deepEqual(op.sent.map((s) => s.target), [DOKU]);
      await t.dispatch(msg(offer(), "https://evil.test", op));
      assert.equal(got.length, 0);
      if (!op) assert.deepEqual(ends, ["no-opener"]);
      // Aufräumen (sonst liefe die 90-s-Zeitgrenze über das Testende hinaus).
      else await t.dispatch(msg(ready({ step: "abort", reason: "timeout" }), DOKU, op));
      assert.equal(t.size(), 0);
    });
  }
});

test("Browser, pass: Herkunft tickets oder kaputte Nonce → kein Empfang, Adresse trotzdem gesäubert", async () => {
  for (const hash of [`#/?werkzeug=secret&uebernahme=${NONCE}&von=tickets`, "#/?werkzeug=secret&uebernahme=zz&von=doku"]) {
    const t = fakeTarget();
    const replaced = [];
    await withGlobals({
      location: { hash, pathname: "/", search: "" },
      history: { state: null, replaceState: (_s, _t, url) => replaced.push(url) },
      opener: fakeWin(), stack: fakeStack, addEventListener: t.add, removeEventListener: t.remove,
    }, async () => {
      assert.equal(H.receive({ checkPermission: async () => true }), null);
      assert.deepEqual(replaced, ["#/?werkzeug=secret"]);
      assert.equal(t.size(), 0);
    });
  }
});

test("Browser, doku: shareToPass öffnet pass ohne Wert in der Adresse, ruft erst nach „bereit“ ab, sendet nur an pass", async () => {
  const t = fakeTarget();
  const win = fakeWin();
  const opened = [];
  let reveals = 0;
  const notes = [];
  const dialog = { error: (m) => notes.push(m), notice: (m) => notes.push(m), warn: (m) => notes.push(m) };
  await withGlobals({
    stack: fakeStack, stackDialog: dialog, addEventListener: t.add, removeEventListener: t.remove,
    open: (url, name) => { opened.push([url, name]); return win; },
  }, async () => {
    const p = H.shareToPass({ from: "doku", label: "Firewall Admin", reveal: async () => { reveals++; return "s3cr3t!"; } });
    assert.equal(opened.length, 1);
    const [url, name] = opened[0];
    assert.equal(name, "_blank");
    assert.ok(url.startsWith(`${PASS}/#/?werkzeug=secret&uebernahme=`));
    assert.ok(!url.includes("s3cr3t") && !url.includes("Firewall"), "weder Wert noch Name in der Adresse");
    const nonce = H.readTicket(new URL(url).hash).nonce;
    const r = { type: H.TYPE, v: H.VERSION, step: "ready", nonce };
    await t.dispatch(msg(r, "https://pass.example.test.evil.test", win));
    await t.dispatch(msg(r, "http://pass.example.test", win));
    await t.dispatch(msg(r, PASS, fakeWin()));
    await t.dispatch(msg({ ...r, nonce: NONCE }, PASS, win));
    assert.equal(reveals, 0, "kein Abruf ohne echtes „bereit“");
    await t.dispatch(msg(r, PASS, win));
    assert.deepEqual(await p, { result: "sent" });
    assert.equal(reveals, 1);
    assert.equal(win.sent.length, 1);
    assert.equal(win.sent[0].target, PASS);
    assert.equal(win.sent[0].msg.value, "s3cr3t!");
    assert.equal(t.size(), 0, "Hörer entfernt");
  });
});

test("Browser, doku: Pop-up blockiert, keine Adresse von pass oder unbekannte Herkunft → kein Abruf, klare Meldung", async () => {
  let reveals = 0;
  const reveal = async () => { reveals++; return "s3cr3t!"; };
  const cases = [
    [{ stack: fakeStack, open: () => null }, "doku", "blocked"],
    [{ stack: undefined, open: () => fakeWin() }, "doku", "unavailable"],
    [{ stack: fakeStack, open: () => fakeWin() }, "tickets", "unavailable"],
  ];
  for (const [g, from, expected] of cases) {
    const t = fakeTarget();
    const notes = [];
    await withGlobals({ ...g, stackDialog: { error: (m) => notes.push(m) }, addEventListener: t.add, removeEventListener: t.remove }, async () => {
      assert.deepEqual(await H.shareToPass({ from, label: "X", reveal }), { result: expected });
      assert.equal(notes.length, 1);
      assert.match(notes[0], /nichts abgerufen/);
      assert.equal(t.size(), 0);
    });
  }
  assert.equal(reveals, 0);
});
