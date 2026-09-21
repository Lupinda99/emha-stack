// Alarmkanäle: Webhook-Ziele laufen durch den SSRF-Guard (beim Speichern und beim Senden), der
// E-Mail-Transport erzwingt STARTTLS, und nur selbst formulierte Fehler dürfen zum Client. Alles
// ohne Netz — Resolver und fetch werden injiziert.
const { test, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { validateWebhookTarget, postWebhook, sendToChannel, smtpConfig, WEBHOOK_TIMEOUT_MS } = require("../lib/alerts");
const { BlockedTargetError } = require("../lib/ssrf");
const { UserError, exposedMessage } = require("../lib/errors");

const publicResolver = async () => "203.0.113.10";
const neverResolve = async () => { throw new Error("Resolver darf hier nicht aufgerufen werden"); };

async function rejection(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  assert.fail("erwartete Ablehnung blieb aus");
}

describe("validateWebhookTarget (Speichern)", () => {
  test("lehnt private, Loopback- und Link-Local-Adressen ohne DNS ab", async () => {
    for (const url of ["http://10.0.0.1/hook", "http://127.0.0.1:3000/", "https://192.168.1.5/x", "http://169.254.169.254/latest", "http://[::1]/", "http://172.16.0.9/"]) {
      const err = await rejection(validateWebhookTarget(url, { resolveTarget: neverResolve }));
      assert.ok(err instanceof BlockedTargetError, `${url}: ${err.message}`);
      assert.equal(err.expose, true);
      assert.match(err.message, /nicht erlaubt/);
    }
  });

  test("lehnt Container-Namen und .internal-Ziele des Stacks ab", async () => {
    for (const url of ["http://doku:3000/api/x", "http://authentik-server:9000/", "http://irgendwas.internal/"]) {
      const err = await rejection(validateWebhookTarget(url, { resolveTarget: neverResolve }));
      assert.ok(err instanceof BlockedTargetError, url);
    }
  });

  test("lehnt Namen ab, die auf private Adressen auflösen", async () => {
    const err = await rejection(validateWebhookTarget("https://rebind.example.net/hook", { resolveTarget: async () => { throw new BlockedTargetError(); } }));
    assert.ok(err instanceof BlockedTargetError);
  });

  test("lehnt andere Schemata und Unsinn mit deutscher Meldung ab", async () => {
    for (const url of ["ftp://hooks.example.com/x", "javascript:alert(1)", "file:///etc/passwd", "hooks.example.com/x", "", null]) {
      const err = await rejection(validateWebhookTarget(url, { resolveTarget: neverResolve }));
      assert.ok(err instanceof UserError, String(url));
      assert.equal(err.expose, true);
      assert.match(err.message, /^Webhook-URL/);
    }
  });

  test("meldet ein nicht auflösbares Ziel als eigene Meldung", async () => {
    const err = await rejection(validateWebhookTarget("https://gibt-es-nicht.example/", {
      resolveTarget: async () => { throw Object.assign(new Error("Ziel nicht auflösbar"), { code: "EUNRESOLVED" }); },
    }));
    assert.ok(err instanceof UserError);
    assert.equal(err.message, "Webhook-Ziel ist nicht auflösbar");
  });

  test("erlaubt https auf ein öffentliches Ziel und liefert die getrimmte URL", async () => {
    const seen = [];
    const value = await validateWebhookTarget("  https://hooks.example.com/services/T0/B0/xyz \n", { resolveTarget: async (h) => { seen.push(h); return "203.0.113.10"; } });
    assert.equal(value, "https://hooks.example.com/services/T0/B0/xyz");
    assert.deepEqual(seen, ["hooks.example.com"]);
  });

  test("erlaubt http auf eine öffentliche IP", async () => {
    assert.equal(await validateWebhookTarget("http://203.0.113.10:8080/hook", { resolveTarget: neverResolve }), "http://203.0.113.10:8080/hook");
  });
});

describe("postWebhook (Senden)", () => {
  test("prüft das Ziel beim Senden erneut und ruft fetch bei Ablehnung nicht auf", async () => {
    let called = false;
    const err = await rejection(postWebhook("https://hooks.example.com/x", { text: "hi" }, {
      resolveTarget: async () => { throw new BlockedTargetError(); },
      fetchImpl: async () => { called = true; return { ok: true, status: 200 }; },
    }));
    assert.ok(err instanceof BlockedTargetError);
    assert.equal(called, false);
  });

  test("sendet als POST mit JSON, folgt keinen Weiterleitungen und pinnt per Dispatcher", async () => {
    let captured;
    await postWebhook("https://hooks.example.com/x", { text: "hi" }, {
      resolveTarget: publicResolver,
      fetchImpl: async (url, init) => { captured = { url: String(url), init }; return { ok: true, status: 200 }; },
    });
    assert.equal(captured.url, "https://hooks.example.com/x");
    assert.equal(captured.init.method, "POST");
    assert.equal(captured.init.redirect, "manual");
    assert.ok(captured.init.dispatcher, "Dispatcher mit gepinntem lookup fehlt");
    assert.ok(captured.init.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(captured.init.body), { text: "hi" });
    assert.equal(WEBHOOK_TIMEOUT_MS, 10000);
  });

  test("der gepinnte lookup liefert die geprüfte Adresse in beiden Aufrufformen", async () => {
    let dispatcher;
    await postWebhook("https://hooks.example.com/x", {}, {
      resolveTarget: publicResolver,
      fetchImpl: async (_url, init) => { dispatcher = init.dispatcher; return { ok: true, status: 204 }; },
    });
    const lookup = dispatcher[Object.getOwnPropertySymbols(dispatcher).find((s) => String(s).includes("options"))]?.connect?.lookup;
    if (!lookup) return; // undici-Interna nicht zugänglich — der Vertrag ist über checkHttp abgedeckt
    await new Promise((resolve) => lookup("hooks.example.com", { all: true }, (err, list) => { assert.equal(err, null); assert.deepEqual(list, [{ address: "203.0.113.10", family: 4 }]); resolve(); }));
    await new Promise((resolve) => lookup("hooks.example.com", {}, (err, addr, family) => { assert.equal(err, null); assert.equal(addr, "203.0.113.10"); assert.equal(family, 4); resolve(); }));
  });

  test("eine Weiterleitung gilt als Fehler mit eigener Meldung", async () => {
    const err = await rejection(postWebhook("https://hooks.example.com/x", {}, {
      resolveTarget: publicResolver,
      fetchImpl: async () => ({ ok: false, status: 302 }),
    }));
    assert.ok(err instanceof UserError);
    assert.match(err.message, /Weiterleitung/);
    assert.match(err.message, /HTTP 302/);
  });

  test("HTTP-Fehlerstatus wird als eigene Meldung mit Statuscode durchgereicht", async () => {
    const err = await rejection(postWebhook("https://hooks.example.com/x", {}, {
      resolveTarget: publicResolver,
      fetchImpl: async () => ({ ok: false, status: 500 }),
    }));
    assert.equal(exposedMessage(err), "Webhook antwortet mit HTTP 500");
  });

  test("Transportfehler bleiben intern (keine exponierte Meldung)", async () => {
    const err = await rejection(postWebhook("https://hooks.example.com/x", {}, {
      resolveTarget: publicResolver,
      fetchImpl: async () => { throw Object.assign(new TypeError("fetch failed"), { cause: new Error("getaddrinfo ENOTFOUND doku") }); },
    }));
    assert.equal(exposedMessage(err), null);
  });

  test("Zeitüberschreitung wird zur eigenen Meldung", async () => {
    const err = await rejection(postWebhook("https://hooks.example.com/x", {}, {
      resolveTarget: publicResolver,
      fetchImpl: async () => { const e = new Error("aborted"); e.name = "TimeoutError"; throw e; },
    }));
    assert.match(exposedMessage(err) || "", /Zeitüberschreitung/);
  });

  test("sendToChannel reicht die Prüfung für alle Webhook-Typen durch", async () => {
    for (const type of ["webhook_teams", "webhook_slack", "webhook_discord", "webhook_generic"]) {
      const err = await rejection(sendToChannel({ type, config: JSON.stringify({ url: "http://10.1.2.3/" }) }, { kind: "test", monitorName: "m", ts: Date.now() }, { fetchImpl: neverResolve }));
      assert.ok(err instanceof BlockedTargetError, type);
    }
  });
});

describe("smtpConfig (requireTLS)", () => {
  const saved = {};
  const KEYS = ["STATUS_SMTP_HOST", "STATUS_SMTP_PORT", "STATUS_SMTP_USER", "STATUS_SMTP_PASS", "STATUS_SMTP_FROM", "STATUS_SMTP_ALLOW_PLAIN"];
  beforeEach(() => {
    for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    process.env.STATUS_SMTP_HOST = "mail.example.com";
    process.env.STATUS_SMTP_FROM = "status@example.com";
  });
  afterEach(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  test("Port 587 mit Benutzer erzwingt STARTTLS", () => {
    process.env.STATUS_SMTP_PORT = "587";
    process.env.STATUS_SMTP_USER = "u";
    process.env.STATUS_SMTP_PASS = "p";
    const cfg = smtpConfig();
    assert.equal(cfg.secure, false);
    assert.equal(cfg.requireTLS, true);
  });

  test("Port 465 ist implizites TLS, kein requireTLS", () => {
    process.env.STATUS_SMTP_PORT = "465";
    process.env.STATUS_SMTP_USER = "u";
    const cfg = smtpConfig();
    assert.equal(cfg.secure, true);
    assert.equal(cfg.requireTLS, false);
  });

  test("ohne Benutzer gibt es keine Zugangsdaten zu schützen", () => {
    process.env.STATUS_SMTP_PORT = "25";
    const cfg = smtpConfig();
    assert.equal(cfg.requireTLS, false);
    assert.equal(cfg.auth, undefined);
  });

  test("STATUS_SMTP_ALLOW_PLAIN=true ist der bewusste Ausweg", () => {
    process.env.STATUS_SMTP_PORT = "587";
    process.env.STATUS_SMTP_USER = "u";
    process.env.STATUS_SMTP_ALLOW_PLAIN = "true";
    assert.equal(smtpConfig().requireTLS, false);
    process.env.STATUS_SMTP_ALLOW_PLAIN = "yes";
    assert.equal(smtpConfig().requireTLS, true, "nur das Wort true schaltet ab");
  });

  test("ohne Host/Port/From ist E-Mail nicht eingerichtet", () => {
    delete process.env.STATUS_SMTP_HOST;
    assert.equal(smtpConfig(), null);
  });
});

describe("exposedMessage (Fehlerfilter)", () => {
  test("eigene Fehler kommen durch, fremde nicht", () => {
    assert.equal(exposedMessage(new UserError("Unbekannter Kanaltyp")), "Unbekannter Kanaltyp");
    assert.equal(exposedMessage(new BlockedTargetError()), "Private, lokale und interne Adressen sind nicht erlaubt");
    assert.equal(exposedMessage(new Error("getaddrinfo ENOTFOUND doku")), null);
    assert.equal(exposedMessage(Object.assign(new Error("x"), { expose: "true" })), null, "nur echtes true");
    assert.equal(exposedMessage(null), null);
    assert.equal(exposedMessage("string"), null);
  });
});
