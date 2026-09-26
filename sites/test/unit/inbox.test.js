'use strict';
// Kontaktformular-Postfach: Einsendung wird vor dem Mailversand abgelegt; faellt der Konnektor aus,
// bekommt der Besucher trotzdem eine Bestaetigung und die Nachricht steht mit Status im Postfach.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../../lib/app');
const { createFormTokens } = require('../../lib/formtoken');
const { storeMessage, setMailStatus } = require('../../lib/inbox');

const SUFFIX = '.sites.test';
let server, app, port, dataDir, inboxDir, clock, formTokens, mailOk;
let ip = 1;

function post(body, toPort = port) {
  const payload = new URLSearchParams(body).toString();
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: toPort,
        path: '/__form/contact',
        method: 'POST',
        headers: {
          Host: `kunde${SUFFIX}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(payload),
          Accept: 'application/json',
          'X-Forwarded-For': `10.1.0.${ip++}`,
        },
      },
      (res) => {
        let out = '';
        res.on('data', (c) => (out += c));
        res.on('end', () => resolve({ status: res.statusCode, body: out }));
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}
function token() {
  const t = formTokens.issue('kunde');
  clock += 3100;
  return t;
}
// Seit T-S1/Befund-3-Fix liegt der Versandstatus in einer eigenen `<id>.mail.json` (Kopfkommentar
// lib/inbox.js) -- hier zum Basis-Objekt zusammengeführt, damit die Tests unten unverändert auf
// `mail`/`mailError` prüfen können, ohne das interne Dateilayout zu kennen.
function messages() {
  const dir = path.join(inboxDir, 'kunde');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.mail.json') && !f.endsWith('.read.json'))
    .sort()
    .map((f) => {
      const base = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      let mail = { mail: 'ausstehend', mailError: null };
      try {
        mail = JSON.parse(fs.readFileSync(path.join(dir, f.replace(/\.json$/, '.mail.json')), 'utf8'));
      } catch { /* noch kein Versandstatus geschrieben */ }
      return { ...base, ...mail, readAt: base.readAt ?? null };
    });
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-inbox-test-'));
  inboxDir = path.join(dataDir, '.inbox');
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  fs.writeFileSync(
    path.join(dataDir, 'registry.json'),
    JSON.stringify({ kunde: { label: 'Kunde', passwordHash: null, contactForm: { enabled: true, to: 'kontakt@kunde.de' } } })
  );
  clock = 1_000_000;
  formTokens = createFormTokens({ now: () => clock, minFillMs: 3000 });
  app = createApp({
    dataDir,
    siteSuffix: SUFFIX,
    delegateSuffix: '',
    delegateDataDir: '',
    formTokens,
    inboxDir,
    sendMail: async () => (mailOk ? { ok: true } : { ok: false, reason: 'smtp 550 interne details' }),
  });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(async () => {
  app.limiter.stop();
  app.formLimiter.stop();
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('erfolgreicher Versand: Nachricht liegt im Postfach mit Status "gesendet"', async () => {
  mailOk = true;
  const r = await post({ name: 'Anna', email: 'anna@example.com', message: 'Bitte Rückruf', _ft: token() });
  assert.equal(r.status, 200);
  const all = messages();
  assert.equal(all.length, 1);
  assert.equal(all[0].mail, 'gesendet');
  assert.equal(all[0].name, 'Anna');
  assert.equal(all[0].message, 'Bitte Rückruf');
  assert.equal(all[0].readAt, null);
});

test('Konnektor faellt aus: Besucher bekommt Bestaetigung, Nachricht bleibt mit "fehlgeschlagen" (ohne Details)', async () => {
  mailOk = false;
  const r = await post({ name: 'Bernd', message: 'Angebot bitte', _ft: token() });
  assert.equal(r.status, 200, 'abgelegt -> kein Fehler fuer den Besucher');
  const last = messages().pop();
  assert.equal(last.name, 'Bernd');
  assert.equal(last.mail, 'fehlgeschlagen');
  assert.ok(!String(last.mailError).includes('smtp'), 'keine Konnektor-Details in der Datei');
});

test('Honeypot wird nicht abgelegt', async () => {
  mailOk = true;
  const count = messages().length;
  await post({ message: 'spam', _hp: 'x', _ft: token() });
  assert.equal(messages().length, count);
});

test('storeMessage ohne Postfach-Verzeichnis oder mit ungueltigem Slug liefert null und wirft nicht', () => {
  assert.equal(storeMessage('', 'kunde', { message: 'x' }), null);
  assert.equal(storeMessage(inboxDir, '../boese', { message: 'x' }), null);
  assert.doesNotThrow(() => setMailStatus(inboxDir, 'kunde', 'gibt-es-nicht', true));
});

test('ohne Postfach und bei Konnektor-Ausfall bleibt es beim Fehler fuer den Besucher', async () => {
  const noInbox = createApp({
    dataDir,
    siteSuffix: SUFFIX,
    delegateSuffix: '',
    delegateDataDir: '',
    formTokens,
    inboxDir: '',
    sendMail: async () => ({ ok: false }),
  });
  const s = http.createServer(noInbox);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  try {
    const r = await post({ message: 'x', _ft: token() }, s.address().port);
    assert.equal(r.status, 400);
  } finally {
    noInbox.limiter.stop();
    noInbox.formLimiter.stop();
    await new Promise((r) => s.close(r));
  }
});
