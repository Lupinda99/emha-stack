const { test } = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const { EventEmitter } = require("events");
const { checkSmtp } = require("../lib/checkers/smtp");
const { BlockedTargetError } = require("../lib/ssrf");

// Fake-SMTP auf 127.0.0.1 mit zufälligem Port. Der Server wird in jedem Fall wieder geschlossen
// und offene Sockets zerstört, sonst bleibt der Testprozess hängen.
async function withFakeSmtp(handler, fn) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    handler(socket);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await fn(server.address().port);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

// Antwortet zeilenweise auf Kommandos. `replies` bildet Kommando-Präfix auf Antworttext ab.
function scriptedServer(banner, replies) {
  return (socket) => {
    socket.write(banner);
    socket.on("data", (chunk) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/).filter(Boolean)) {
        const key = Object.keys(replies).find((k) => line.toUpperCase().startsWith(k));
        if (key) socket.write(replies[key]);
      }
    });
  };
}

const OK_DEPS = {
  resolveTarget: async () => "127.0.0.1",
  reverse: async () => ["mail.example.test."],
};

function futureCert(days) {
  return { valid_to: new Date(Date.now() + days * 24 * 60 * 60 * 1000).toUTCString() };
}

// Minimaler TLS-Ersatz: EventEmitter mit den Methoden, die der Checker benutzt.
function fakeTlsSocket(cert) {
  const socket = new EventEmitter();
  socket.written = [];
  socket.getPeerCertificate = () => cert;
  socket.write = (data) => { socket.written.push(String(data)); return true; };
  socket.destroy = () => { socket.destroyed = true; };
  return socket;
}

test("Banner und EHLO ergeben up; mehrzeilige Antwort wird zu Erweiterungen", async () => {
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP bereit\r\n", {
      EHLO: "250-mail.example.test\r\n250-SIZE 10240000\r\n250-STARTTLS\r\n250 PIPELINING\r\n",
      QUIT: "221 bye\r\n",
    }),
    (port) => checkSmtp(`mail.example.test:${port}`, { starttls: false }, OK_DEPS),
  );
  assert.equal(result.up, true);
  assert.deepEqual(result.meta.extensions, ["SIZE 10240000", "STARTTLS", "PIPELINING"]);
  assert.equal(result.meta.starttls, true);
  assert.equal(result.meta.banner, "220 mail.example.test ESMTP bereit");
  assert.deepEqual(result.meta.ptr, ["mail.example.test"]);
  assert.equal(result.meta.warn, false);
  assert.ok(typeof result.latencyMs === "number");
  assert.match(result.detail, /STARTTLS angeboten/);
});

test("kein STARTTLS im EHLO setzt warn", async () => {
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", { EHLO: "250-mail.example.test\r\n250 PIPELINING\r\n" }),
    (port) => checkSmtp(`mail.example.test:${port}`, {}, OK_DEPS),
  );
  assert.equal(result.up, true);
  assert.equal(result.meta.starttls, false);
  assert.equal(result.meta.warn, true);
  assert.match(result.detail, /kein STARTTLS angeboten/);
});

test("fehlender PTR setzt warn", async () => {
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", { EHLO: "250-mail.example.test\r\n250 STARTTLS\r\n" }),
    (port) => checkSmtp(`mail.example.test:${port}`, { starttls: false }, {
      ...OK_DEPS,
      reverse: async () => { throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }); },
    }),
  );
  assert.equal(result.up, true);
  assert.equal(result.meta.ptr, null);
  assert.equal(result.meta.warn, true);
  assert.match(result.detail, /kein PTR/);
});

test("fehlender PTR warnt nicht, wenn requirePtr abgeschaltet ist", async () => {
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", { EHLO: "250-mail.example.test\r\n250 STARTTLS\r\n" }),
    (port) => checkSmtp(`mail.example.test:${port}`, { starttls: false, requirePtr: false }, {
      ...OK_DEPS,
      reverse: async () => { throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }); },
    }),
  );
  assert.equal(result.up, true);
  assert.equal(result.meta.ptr, null);
  assert.equal(result.meta.warn, false);
  assert.match(result.detail, /kein PTR/);
});

test("STARTTLS wird genutzt und das Zertifikat ausgewertet", async () => {
  let upgradeOptions = null;
  const tlsSocket = fakeTlsSocket(futureCert(63));
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", {
      EHLO: "250-mail.example.test\r\n250 STARTTLS\r\n",
      STARTTLS: "220 Bereit für TLS\r\n",
    }),
    (port) => checkSmtp(`mail.example.test:${port}`, {}, {
      ...OK_DEPS,
      tlsConnect: (options) => {
        upgradeOptions = options;
        setImmediate(() => tlsSocket.emit("secureConnect"));
        return tlsSocket;
      },
    }),
  );
  assert.equal(result.up, true);
  assert.equal(result.meta.starttls, true);
  assert.equal(result.meta.tlsDaysRemaining, 63);
  assert.ok(result.meta.tlsValidTo);
  assert.equal(result.meta.warn, false);
  assert.match(result.detail, /STARTTLS · Zertifikat noch 63 Tage/);
  // Hochstufung läuft über denselben Socket, SNI ist der eingegebene Hostname.
  assert.ok(upgradeOptions.socket);
  assert.equal(upgradeOptions.servername, "mail.example.test");
  assert.equal(upgradeOptions.rejectUnauthorized, false);
  assert.deepEqual(tlsSocket.written, ["QUIT\r\n"]);
});

test("bald ablaufendes Zertifikat setzt warn", async () => {
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", {
      EHLO: "250-mail.example.test\r\n250 STARTTLS\r\n",
      STARTTLS: "220 los\r\n",
    }),
    (port) => checkSmtp(`mail.example.test:${port}`, { tlsWarnDays: 21 }, {
      ...OK_DEPS,
      tlsConnect: (options) => {
        const socket = fakeTlsSocket(futureCert(5));
        setImmediate(() => socket.emit("secureConnect"));
        return socket;
      },
    }),
  );
  assert.equal(result.up, true);
  assert.equal(result.meta.tlsDaysRemaining, 5);
  assert.equal(result.meta.warn, true);
  assert.match(result.detail, /Zertifikat noch 5 Tage/);
});

test("config.starttls=false unterbindet die Hochstufung", async () => {
  let upgraded = false;
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", {
      EHLO: "250-mail.example.test\r\n250 STARTTLS\r\n",
      STARTTLS: "220 los\r\n",
    }),
    (port) => checkSmtp(`mail.example.test:${port}`, { starttls: false }, {
      ...OK_DEPS,
      tlsConnect: () => { upgraded = true; return fakeTlsSocket(futureCert(10)); },
    }),
  );
  assert.equal(upgraded, false);
  assert.equal(result.meta.tlsDaysRemaining, null);
  assert.equal(result.meta.starttls, true);
  assert.equal(result.meta.warn, false);
});

test("abgelehntes STARTTLS wird als fehlendes TLS gewertet", async () => {
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", {
      EHLO: "250-mail.example.test\r\n250 STARTTLS\r\n",
      STARTTLS: "454 TLS gerade nicht verfügbar\r\n",
    }),
    (port) => checkSmtp(`mail.example.test:${port}`, {}, OK_DEPS),
  );
  assert.equal(result.up, true);
  assert.equal(result.meta.starttls, false);
  assert.equal(result.meta.warn, true);
  assert.match(result.detail, /STARTTLS abgelehnt/);
});

test("Port 465 spricht sofort TLS", async () => {
  const socket = fakeTlsSocket(futureCert(200));
  socket.write = (data) => {
    socket.written.push(String(data));
    if (String(data).startsWith("EHLO")) setImmediate(() => socket.emit("data", Buffer.from("250-mail.example.test\r\n250 PIPELINING\r\n")));
    return true;
  };
  socket.written = [];
  // Banner erst im übernächsten Tick, damit der Checker seinen Leser anhängen konnte.
  setImmediate(() => {
    socket.emit("secureConnect");
    setImmediate(() => socket.emit("data", Buffer.from("220 mail.example.test ESMTP\r\n")));
  });
  const result = await checkSmtp("mail.example.test:465", {}, {
    ...OK_DEPS,
    tlsConnect: () => socket,
  });
  assert.equal(result.up, true);
  assert.equal(result.meta.starttls, null);
  assert.equal(result.meta.tlsDaysRemaining, 200);
  assert.equal(result.meta.warn, false);
  assert.match(result.detail, /implizites TLS/);
});

test("Begrüßung ungleich 220 ist down", async () => {
  const result = await withFakeSmtp(
    (socket) => socket.write("554 mail.example.test ESMTP nicht verfügbar\r\n"),
    (port) => checkSmtp(`mail.example.test:${port}`, {}, OK_DEPS),
  );
  assert.equal(result.up, false);
  assert.equal(result.meta, null);
  assert.match(result.detail, /^Unerwartete Begrüßung: 554 /);
});

test("EHLO-Ablehnung ist down", async () => {
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", { EHLO: "502 nicht implementiert\r\n" }),
    (port) => checkSmtp(`mail.example.test:${port}`, {}, OK_DEPS),
  );
  assert.equal(result.up, false);
  assert.match(result.detail, /^EHLO abgelehnt: 502 /);
});

test("geschlossener Port meldet nicht erreichbar", async () => {
  const port = await withFakeSmtp(() => {}, (p) => p); // Server sofort wieder zu
  const result = await checkSmtp(`mail.example.test:${port}`, {}, OK_DEPS);
  assert.equal(result.up, false);
  assert.equal(result.detail, `Port ${port} nicht erreichbar`);
});

test("schweigender Server läuft in die Zeitüberschreitung", async () => {
  const result = await withFakeSmtp(
    () => { /* nimmt die Verbindung an, sagt aber nichts */ },
    (port) => checkSmtp(`mail.example.test:${port}`, { timeoutMs: 400 }, OK_DEPS),
  );
  assert.equal(result.up, false);
  assert.equal(result.detail, "Zeitüberschreitung");
});

test("Server, der die Verbindung sofort schließt", async () => {
  const result = await withFakeSmtp(
    (socket) => socket.end(),
    (port) => checkSmtp(`mail.example.test:${port}`, {}, OK_DEPS),
  );
  assert.equal(result.up, false);
  assert.equal(result.detail, "Verbindung vom Server geschlossen");
});

test("ungültiges Ziel wird abgelehnt, ohne zu verbinden", async () => {
  const result = await checkSmtp("mail.example.test:99999", {}, {
    resolveTarget: async () => { throw new Error("darf nicht aufgerufen werden"); },
  });
  assert.deepEqual(result, { up: false, latencyMs: null, detail: "Ungültiges Ziel (host[:port])", meta: null });
});

test("geblocktes Ziel liefert die Meldung des Guards", async () => {
  const result = await checkSmtp("localhost", {}, {
    resolveTarget: async () => { throw new BlockedTargetError(); },
  });
  assert.equal(result.up, false);
  assert.match(result.detail, /nicht erlaubt/);
});

test("nicht auflösbares Ziel ist down", async () => {
  const result = await checkSmtp("mail.example.test", {}, {
    resolveTarget: async () => { throw Object.assign(new Error("x"), { code: "EUNRESOLVED" }); },
  });
  assert.equal(result.detail, "Ziel nicht auflösbar");
});

// N4: wer „mail.kunde.de:2525" einträgt, meint 2525. Vorher gewann ein per API gesetztes
// config.port still über die Eingabe, und der Monitor prüfte einen ganz anderen Dienst.
test("Port im Ziel gewinnt über config.port", async () => {
  const seen = [];
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", { EHLO: "250 mail.example.test\r\n" }),
    (port) => checkSmtp(`mail.example.test:${port}`, { port: 9, starttls: false }, {
      ...OK_DEPS,
      connect: (options) => { seen.push(options.port); return net.connect(options); },
    }).then((res) => ({ res, port })),
  );
  assert.deepEqual(seen, [result.port], "verbunden wurde mit dem Port aus dem Ziel, nicht mit config.port");
  assert.equal(result.res.up, true);
});

test("config.port greift nur, wenn das Ziel keinen Port nennt", async () => {
  const seen = [];
  const result = await withFakeSmtp(
    scriptedServer("220 mail.example.test ESMTP\r\n", { EHLO: "250 mail.example.test\r\n" }),
    (port) => checkSmtp("mail.example.test", { port, starttls: false }, {
      ...OK_DEPS,
      connect: (options) => { seen.push(options.port); return net.connect(options); },
    }).then((res) => ({ res, port })),
  );
  assert.deepEqual(seen, [result.port]);
  assert.equal(result.res.up, true);
});

test("EHLO-Name aus der Konfiguration wird geprüft und gesendet", async () => {
  const lines = [];
  const result = await withFakeSmtp(
    (socket) => {
      socket.write("220 mail.example.test ESMTP\r\n");
      socket.on("data", (chunk) => {
        const line = chunk.toString("utf8").trim();
        lines.push(line);
        if (line.toUpperCase().startsWith("EHLO")) socket.write("250 mail.example.test\r\n");
      });
    },
    (port) => checkSmtp(`mail.example.test:${port}`, { heloName: "boese\r\nRCPT TO: x" }, OK_DEPS),
  );
  assert.equal(result.up, true);
  assert.equal(lines[0], "EHLO status-check.invalid");
});
