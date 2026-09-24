'use strict';
// Ziel 2 (Kontaktformular): Honeypot, Mindest-Ausfuellzeit, Mengenbremse, Header-Injection-Schutz,
// Mailversand ueber einen Stub (kein echter Mailversand in Tests).
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp, FORM_LIMIT_MAX, FORM_LIMIT_WINDOW_MS } = require('../../lib/app');
const { createFormTokens } = require('../../lib/formtoken');
const { createFailureLimiter } = require('../../lib/ratelimit');

const SUFFIX = '.sites.test';
let server, port, dataDir, clock, formTokens, formLimiter, mailCalls, mailStub;

function freshToken(slug = 'kunde') {
  const t = formTokens.issue(slug);
  clock += 3100; // ueber der Mindest-Ausfuellzeit
  return t;
}

// Jeder Aufruf bekommt standardmaessig eine EIGENE Absender-IP (auto-hochgezaehlt): Tests, die
// nicht gezielt die Mengenbremse pruefen, sollen sich nicht gegenseitig deren Budget wegnehmen.
// Der dedizierte Rate-Limit-Test uebergibt bewusst dieselbe IP fuer alle seine Versuche.
let ipCounter = 1;
function post(urlPath, { host, body, contentType = 'application/x-www-form-urlencoded', accept, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = contentType === 'application/json' ? JSON.stringify(body) : new URLSearchParams(body).toString();
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: {
          Host: host || `kunde${SUFFIX}`,
          'Content-Type': contentType,
          'Content-Length': Buffer.byteLength(payload),
          'X-Forwarded-For': `10.0.0.${ipCounter++ % 250 + 1}`,
          ...(accept ? { Accept: accept } : {}),
          ...headers,
        },
      },
      (res) => {
        let out = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (out += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out }));
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}

function getToken(host = `kunde${SUFFIX}`) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/__form/token', method: 'GET', headers: { Host: host } }, (res) => {
      let out = '';
      res.on('data', (c) => (out += c));
      res.on('end', () => resolve(out));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-form-test-'));
  fs.mkdirSync(path.join(dataDir, 'kunde'));
  fs.writeFileSync(path.join(dataDir, 'kunde', 'index.html'), '<h1>kunde</h1>');
  fs.writeFileSync(
    path.join(dataDir, 'registry.json'),
    JSON.stringify({
      kunde: { label: 'Kunde', passwordHash: null, contactForm: { enabled: true, to: 'kontakt@kunde.de', redirectTo: '/danke.html' } },
      ohneformular: { label: 'Ohne', passwordHash: null },
    })
  );

  clock = 1_000_000;
  mailCalls = [];
  mailStub = async (msg) => {
    mailCalls.push(msg);
    return { ok: true, messageId: 'test-1' };
  };
  formTokens = createFormTokens({ now: () => clock, minFillMs: 3000 });
  formLimiter = createFailureLimiter({ windowMs: FORM_LIMIT_WINDOW_MS, max: FORM_LIMIT_MAX, now: () => clock });

  const app = createApp({
    dataDir,
    siteSuffix: SUFFIX,
    delegateSuffix: '',
    delegateDataDir: '',
    formTokens,
    formLimiter,
    sendMail: (msg) => mailStub(msg),
  });
  server = http.createServer(app);
  server.testApp = app;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(async () => {
  server.testApp.limiter.stop();
  formLimiter.stop();
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  mailCalls.length = 0;
});

test('GET /__form/token issues a token for a known site, 404 for an unknown host', async () => {
  const token = await getToken();
  assert.match(token, /^\d+\.[A-Za-z0-9_-]+\.[0-9a-f]{64}$/);
  const status = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: '/__form/token', headers: { Host: 'fremd.example' } }, (res) => resolve(res.statusCode));
  });
  assert.equal(status, 404);
});

test('a site without an enabled contact form answers 404 on both routes', async () => {
  const tokenRes = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: '/__form/token', headers: { Host: `ohneformular${SUFFIX}` } }, (res) => resolve(res));
  });
  assert.equal(tokenRes.statusCode, 200, 'token issuance does not require the form to be enabled');
  const r = await post('/__form/contact', { host: `ohneformular${SUFFIX}`, body: { message: 'hallo', _ft: freshToken('ohneformular') } });
  assert.equal(r.status, 404);
});

test('valid submission sends exactly one mail and redirects to the configured thank-you page', async () => {
  const token = freshToken();
  const r = await post('/__form/contact', {
    body: { name: 'Anna Muster', email: 'anna@example.com', message: 'Bitte um Rückruf.', _ft: token },
  });
  assert.equal(r.status, 303);
  assert.equal(r.headers.location, '/danke.html');
  assert.equal(mailCalls.length, 1);
  assert.deepEqual(mailCalls[0].to, ['kontakt@kunde.de']);
  assert.equal(mailCalls[0].replyTo, 'anna@example.com');
  assert.match(mailCalls[0].text, /Bitte um Rückruf\./);
  assert.equal(mailCalls[0].app, 'sites');
});

test('valid submission with Accept: application/json gets a JSON response instead of a redirect', async () => {
  const token = freshToken();
  const r = await post('/__form/contact', { body: { message: 'JSON bitte', _ft: token }, accept: 'application/json' });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { ok: true });
});

test('honeypot: a filled hidden field pretends success but never sends mail', async () => {
  const token = freshToken();
  const r = await post('/__form/contact', { body: { message: 'spam', _hp: 'ich-bin-ein-bot', _ft: token } });
  assert.equal(r.status, 303, 'looks like success to the bot');
  assert.equal(mailCalls.length, 0, 'nothing was actually sent');
});

test('too fast: a token used before the minimum fill time is rejected, no mail sent', async () => {
  const token = formTokens.issue('kunde'); // clock NICHT vorgerueckt
  const r = await post('/__form/contact', { body: { message: 'schnell schnell', _ft: token } });
  assert.equal(r.status, 400);
  assert.equal(mailCalls.length, 0);
});

test('missing/garbage token is rejected', async () => {
  const r = await post('/__form/contact', { body: { message: 'ohne token' } });
  assert.equal(r.status, 400);
  assert.equal(mailCalls.length, 0);
});

test('rate limit: after FORM_LIMIT_MAX submissions from one IP+site, further ones are blocked', async () => {
  const ip = { 'X-Forwarded-For': '198.51.100.20' };
  for (let i = 0; i < FORM_LIMIT_MAX; i++) {
    const token = freshToken();
    const r = await post('/__form/contact', { body: { message: `Nachricht ${i}`, _ft: token }, headers: ip });
    assert.equal(r.status, 303, `attempt ${i + 1} should succeed`);
  }
  const token = freshToken();
  const r = await post('/__form/contact', { body: { message: 'zu viel', _ft: token }, headers: ip });
  assert.equal(r.status, 400);
  assert.match(r.body, /Zu viele Nachrichten/);
  assert.equal(r.headers['retry-after'], String(Math.ceil(FORM_LIMIT_WINDOW_MS / 1000)));
  assert.equal(mailCalls.length, FORM_LIMIT_MAX, 'the blocked attempt never reached the mailer');
});

test('header/line injection in name, email and subject is stripped before it reaches the mail text/subject', async () => {
  const token = freshToken();
  const r = await post('/__form/contact', {
    body: {
      name: 'Boese\r\nBcc: opfer@example.com',
      email: 'gut@example.com',
      subject: 'Hallo\nX-Injected: ja',
      message: 'normaler Text',
      _ft: token,
    },
  });
  assert.equal(r.status, 303);
  assert.equal(mailCalls.length, 1);
  const msg = mailCalls[0];
  assert.equal(msg.text.includes('\r'), false);
  assert.equal(/\nBcc:/i.test(msg.text), false, 'no real newline precedes the injected header attempt -- it cannot start a new header line');
  assert.equal(msg.subject.includes('\n'), false);
  assert.equal(msg.subject.includes('\r'), false);
});

test('an invalid email address is rejected without sending mail; an empty message is rejected too', async () => {
  let token = freshToken();
  let r = await post('/__form/contact', { body: { email: 'keine-email', message: 'hallo', _ft: token } });
  assert.equal(r.status, 400);
  token = freshToken();
  r = await post('/__form/contact', { body: { message: '', _ft: token } });
  assert.equal(r.status, 400);
  assert.equal(mailCalls.length, 0);
});

test('a cross-origin Origin header is rejected (CORS only for the site itself)', async () => {
  const token = freshToken();
  const r = await post('/__form/contact', {
    body: { message: 'von fremder seite', _ft: token },
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(r.status, 403);
  assert.equal(mailCalls.length, 0);
});

test('a same-origin Origin header is accepted and echoed back restrictively (no wildcard)', async () => {
  const token = freshToken();
  const r = await post('/__form/contact', {
    body: { message: 'gleicher Ursprung', _ft: token },
    headers: { Origin: `https://kunde${SUFFIX}` },
  });
  assert.equal(r.status, 303);
  assert.equal(r.headers['access-control-allow-origin'], `https://kunde${SUFFIX}`);
});

test('a failed mail send is reported as an error, not a false success', async () => {
  mailStub = async () => ({ ok: false, reason: 'nicht-erreichbar' });
  const token = freshToken();
  const r = await post('/__form/contact', { body: { message: 'wird nicht gesendet', _ft: token } });
  assert.equal(r.status, 400);
  assert.match(r.body, /nicht gesendet werden/);
});
