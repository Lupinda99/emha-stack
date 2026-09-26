const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp, validateProfileBody, escapeVcardField, buildVcardQrContent, MAX_FIELD_LEN } = require("../lib/app");

const SECRET = "test-secret";

// Gemockter pg-Pool: merkt sich Profile je Nutzername in einer Map, versteht genau die drei
// SQL-Formen, die lib/app.js absetzt. Kein echter Postgres noetig.
function fakePool() {
  const rows = new Map();
  const queries = [];
  return {
    rows,
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (/^SELECT 1$/.test(sql.trim())) return { rows: [{ "?column?": 1 }] };
      if (/^INSERT INTO user_profiles/.test(sql.trim())) {
        const [username, strasse, plz, ort, telefon] = params;
        rows.set(username, { strasse, plz, ort, telefon });
        return { rows: [], rowCount: 1 };
      }
      if (/^SELECT .* FROM user_profiles WHERE authentik_username = \$1$/s.test(sql.trim())) {
        const row = rows.get(params[0]);
        return { rows: row ? [row] : [] };
      }
      throw new Error(`fakePool: unbekannte Abfrage: ${sql}`);
    },
  };
}

async function withServer(pool, fn) {
  const app = createApp({ pool, internalSecret: SECRET });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// Authentik schickt UTF-8, Node liest Header als latin1: ein Test-Client muss den Wert also so
// senden, wie er auf dem Draht ankommt — jedes UTF-8-Byte als ein latin1-Zeichen.
function wireHeader(value) {
  return Buffer.from(value, "utf8").toString("latin1");
}

function authHeaders(extra = {}) {
  return {
    "X-Internal-Auth": SECRET,
    "X-Authentik-Username": "jmueller",
    "X-Authentik-Name": wireHeader("Jörg Müller"),
    "X-Authentik-Email": "j.mueller@example.test",
    "X-Authentik-Groups": "staff|admins",
    ...extra,
  };
}

async function call(base, path, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: body ? { ...headers, "Content-Type": "application/json" } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* text/plain */ }
  return { status: res.status, json, text };
}

test("createApp hat keine Nebenwirkung und verlangt einen Pool", () => {
  assert.throws(() => createApp({}), /pool fehlt/);
  assert.equal(typeof createApp({ pool: fakePool(), internalSecret: SECRET }), "function");
});

test("ohne X-Internal-Auth: 403 auf jeder Route ausser /healthz und /readyz", async () => {
  const pool = fakePool();
  await withServer(pool, async (base) => {
    assert.equal((await call(base, "/api/me")).status, 403);
    assert.equal((await call(base, "/api/profile", { headers: { "X-Internal-Auth": "falsch" } })).status, 403);
    assert.equal((await call(base, "/healthz")).status, 200);
    assert.equal((await call(base, "/readyz")).status, 200);
  });
});

test("leeres INTERNAL_SECRET schliesst alles (fail-closed)", async () => {
  const app = createApp({ pool: fakePool(), internalSecret: "" });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/me`, { headers: { "X-Internal-Auth": "" } });
    assert.equal(res.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("/api/me dekodiert UTF-8-Header und liest Gruppen", async () => {
  await withServer(fakePool(), async (base) => {
    const r = await call(base, "/api/me", { headers: authHeaders() });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { user: "jmueller", name: "Jörg Müller", email: "j.mueller@example.test", isAdmin: true });
    const r2 = await call(base, "/api/me", { headers: authHeaders({ "X-Authentik-Groups": "staff" }) });
    assert.equal(r2.json.isAdmin, false);
  });
});

test("GET/PUT /api/profile: 401 ohne Nutzername, leeres Profil, Roundtrip mit Umlauten", async () => {
  const pool = fakePool();
  await withServer(pool, async (base) => {
    assert.equal((await call(base, "/api/profile", { headers: { "X-Internal-Auth": SECRET } })).status, 401);
    assert.equal((await call(base, "/api/profile", { method: "PUT", headers: { "X-Internal-Auth": SECRET }, body: {} })).status, 401);

    const empty = await call(base, "/api/profile", { headers: authHeaders() });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.json, { name: "Jörg Müller", email: "j.mueller@example.test", strasse: "", plz: "", ort: "", telefon: "" });

    const put = await call(base, "/api/profile", {
      method: "PUT",
      headers: authHeaders(),
      body: { strasse: " Königstraße 1 ", plz: "89073", ort: "Ulm", telefon: "+49 731 123456" },
    });
    assert.equal(put.status, 200);
    assert.deepEqual(put.json, { ok: true });
    // Zeilenschluessel kommt ausschliesslich aus dem Header, nie aus dem Body.
    assert.equal(pool.queries.at(-1).params[0], "jmueller");

    const got = await call(base, "/api/profile", { headers: authHeaders() });
    assert.deepEqual(got.json, { name: "Jörg Müller", email: "j.mueller@example.test", strasse: "Königstraße 1", plz: "89073", ort: "Ulm", telefon: "+49 731 123456" });
  });
});

test("PUT /api/profile lehnt zu lange und nicht-textliche Felder mit 400 ab, ohne zu speichern", async () => {
  const pool = fakePool();
  await withServer(pool, async (base) => {
    const tooLong = await call(base, "/api/profile", {
      method: "PUT",
      headers: authHeaders(),
      body: { strasse: "x".repeat(MAX_FIELD_LEN + 1) },
    });
    assert.equal(tooLong.status, 400);
    assert.match(tooLong.json.error, /strasse/);
    assert.match(tooLong.json.error, new RegExp(String(MAX_FIELD_LEN)));

    const wrongType = await call(base, "/api/profile", { method: "PUT", headers: authHeaders(), body: { plz: 89073 } });
    assert.equal(wrongType.status, 400);
    assert.match(wrongType.json.error, /plz/);

    assert.equal(pool.rows.size, 0, "abgelehnte Eingaben duerfen nicht persistiert werden");

    const exact = await call(base, "/api/profile", { method: "PUT", headers: authHeaders(), body: { ort: "y".repeat(MAX_FIELD_LEN) } });
    assert.equal(exact.status, 200, "genau MAX_FIELD_LEN Zeichen sind erlaubt");
  });
});

// A7-Audit (profile/lib/app.js:28-40): bisher wurden PLZ/Telefon nur auf Typ und Laenge geprueft,
// eine kaputte Nummer landete ungeprueft im vCard-QR.
test("PUT /api/profile lehnt eine falsch formatierte PLZ oder Telefonnummer mit 400 ab", async () => {
  const pool = fakePool();
  await withServer(pool, async (base) => {
    const badPlz = await call(base, "/api/profile", { method: "PUT", headers: authHeaders(), body: { plz: "89AB3" } });
    assert.equal(badPlz.status, 400);
    assert.match(badPlz.json.error, /PLZ/);

    // Review-Nachbesserung: 3 Ziffern bleiben ungueltig (unter dem AT/CH-Minimum von 4).
    const shortPlz = await call(base, "/api/profile", { method: "PUT", headers: authHeaders(), body: { plz: "890" } });
    assert.equal(shortPlz.status, 400);

    const badPhone = await call(base, "/api/profile", { method: "PUT", headers: authHeaders(), body: { telefon: "ruf-mich-an" } });
    assert.equal(badPhone.status, 400);
    assert.match(badPhone.json.error, /Telefonnummer/);

    assert.equal(pool.rows.size, 0, "abgelehnte PLZ/Telefon duerfen nicht persistiert werden");

    const good = await call(base, "/api/profile", {
      method: "PUT",
      headers: authHeaders(),
      body: { plz: "89073", telefon: "+49 (731) 123-456" },
    });
    assert.equal(good.status, 200);

    // Leere Werte bleiben erlaubt — die Felder sind freiwillig, kein Pflichtformat.
    const empty = await call(base, "/api/profile", { method: "PUT", headers: authHeaders(), body: { plz: "", telefon: "" } });
    assert.equal(empty.status, 200);
  });
});

// Review-Nachbesserung: 5 Ziffern hätte österreichische/schweizer PLZ (4-stellig) ausgeschlossen;
// Telefon war bei 20 Zeichen zu knapp fuer Durchwahl-Schreibweisen.
test("PUT /api/profile akzeptiert eine 4-stellige PLZ (AT/CH) und eine Telefonnummer bis 30 Zeichen", async () => {
  const pool = fakePool();
  await withServer(pool, async (base) => {
    const atPlz = await call(base, "/api/profile", { method: "PUT", headers: authHeaders(), body: { plz: "1010" } });
    assert.equal(atPlz.status, 200, JSON.stringify(atPlz.json));

    const longPhone = "+49 (731) 123456-4567"; // > 20 Zeichen, waere unter der alten Grenze abgelehnt worden
    assert.ok(longPhone.length <= 30 && longPhone.length > 20, `Testannahme falsch: Länge ist ${longPhone.length}`);
    const phoneRes = await call(base, "/api/profile", { method: "PUT", headers: authHeaders(), body: { telefon: longPhone } });
    assert.equal(phoneRes.status, 200, JSON.stringify(phoneRes.json));

    const tooLongPhone = await call(base, "/api/profile", { method: "PUT", headers: authHeaders(), body: { telefon: "0" + "1".repeat(30) } }); // 31 Ziffern
    assert.equal(tooLongPhone.status, 400);
  });
});

// Review-Nachbesserung: ein unveraendertes Altfeld darf das Speichern ANDERER Felder nicht
// blockieren, auch wenn es nach dem (verschaerften) Muster fuer sich allein ungueltig waere --
// sonst kaeme niemand mit einer alten, vor dieser Pruefung gespeicherten Nummer mehr an sein
// Profil heran.
test("PUT /api/profile: ein unveränderter, nach heutigem Muster ungültiger Altwert blockiert das Speichern nicht", async () => {
  const pool = fakePool();
  pool.rows.set("jmueller", { strasse: "Alte Str. 1", plz: "12A34", ort: "Alt-Stadt", telefon: "0731 alte-nummer" }); // vor der Pruefung gespeichert
  await withServer(pool, async (base) => {
    // Nur die Strasse aendern, PLZ/Telefon unveraendert mitschicken -> darf NICHT an der jetzt
    // strengeren Pruefung scheitern, weil sich an diesen Feldern nichts geaendert hat.
    const r = await call(base, "/api/profile", {
      method: "PUT",
      headers: authHeaders(),
      body: { strasse: "Neue Str. 2", plz: "12A34", ort: "Alt-Stadt", telefon: "0731 alte-nummer" },
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));

    // Aendert sich der Wert tatsaechlich, greift die Pruefung wie gewohnt.
    const r2 = await call(base, "/api/profile", {
      method: "PUT",
      headers: authHeaders(),
      body: { strasse: "Neue Str. 2", plz: "99Z99", ort: "Alt-Stadt", telefon: "0731 alte-nummer" },
    });
    assert.equal(r2.status, 400);
  });
});

test("validateProfileBody: fehlende Felder sind leer, Objekt-Fremdkoerper werden ignoriert", () => {
  assert.deepEqual(validateProfileBody(undefined), { values: { strasse: "", plz: "", ort: "", telefon: "" } });
  assert.deepEqual(validateProfileBody({ ort: "Ulm", evil: "x" }), { values: { strasse: "", plz: "", ort: "Ulm", telefon: "" } });
  assert.match(validateProfileBody({ telefon: ["1"] }).error, /telefon/);
});

test("validateProfileBody: PLZ (4-5 Ziffern, DE/AT/CH) und Telefon (bis 30 Zeichen) haben ein eigenes Format-Muster", () => {
  assert.equal(validateProfileBody({ plz: "1234" }).values.plz, "1234", "4-stellig (AT/CH) ist gültig");
  assert.equal(validateProfileBody({ plz: "12345" }).values.plz, "12345", "5-stellig (DE) ist gültig");
  assert.match(validateProfileBody({ plz: "123" }).error, /PLZ/, "3-stellig bleibt ungültig");
  assert.match(validateProfileBody({ plz: "123456" }).error, /PLZ/, "6-stellig bleibt ungültig");
  assert.match(validateProfileBody({ telefon: "abc" }).error, /Telefonnummer/);
  assert.equal(validateProfileBody({ telefon: "+49 731 12 34 56" }).values.telefon, "+49 731 12 34 56");
  assert.equal(validateProfileBody({ telefon: "0" + "1".repeat(29) }).values.telefon.length, 30, "genau 30 Zeichen sind erlaubt");
  assert.match(validateProfileBody({ telefon: "0" + "1".repeat(30) }).error, /Telefonnummer/, "31 Zeichen sind zu viel");
});

// Review-Nachbesserung: unveraenderte Altwerte umgehen die Format-Pruefung gezielt nur fuer SICH,
// nicht fuer andere, tatsaechlich geaenderte Felder.
test("validateProfileBody: ein unveränderter Altwert (currentValues) blockiert die Prüfung NICHT, ein geänderter schon", () => {
  const current = { plz: "12A34", telefon: "kaputt-alt" };
  assert.equal(validateProfileBody({ plz: "12A34" }, current).values.plz, "12A34", "unveränderte, altbekannt kaputte PLZ wird durchgelassen");
  assert.equal(validateProfileBody({ telefon: "kaputt-alt" }, current).values.telefon, "kaputt-alt");
  assert.match(validateProfileBody({ plz: "12A99" }, current).error, /PLZ/, "ein GEÄNDERTER, aber weiterhin ungültiger Wert bleibt abgelehnt");
  assert.equal(validateProfileBody({ plz: "54321" }, current).values.plz, "54321", "ein geänderter, jetzt gültiger Wert wird angenommen");
});

test("vCard: Sonderzeichen werden escaped, TEL nur mit Telefonnummer", () => {
  assert.equal(escapeVcardField("a;b,c\\d"), "a\\;b\\,c\\\\d");
  // Kein Zeilenumbruch darf eine eigene vCard-Zeile beginnen.
  assert.equal(escapeVcardField("0731\r\nURL:https://x.test\nEMAIL:y"), "0731\\nURL:https://x.test\\nEMAIL:y");
  assert.equal(buildVcardQrContent({ name: "A\nURL:x", phone: "", email: "" }).split("\n").filter((l) => l.startsWith("URL:")).length, 0);
  const withPhone = buildVcardQrContent({ name: "Müller; Jörg", phone: "+49,1", email: "a@b.test" });
  assert.equal(withPhone, "BEGIN:VCARD\nVERSION:3.0\nN:;Müller\\; Jörg;;;\nFN:Müller\\; Jörg\nTEL:+49\\,1\nEMAIL:a@b.test\nEND:VCARD");
  const noPhone = buildVcardQrContent({ name: "N", phone: "", email: "" });
  assert.doesNotMatch(noPhone, /TEL:|EMAIL:/);
});

test("GET /api/vcard-qr: 400 ohne Namen, sonst QR als Data-URL und escapte vCard", async () => {
  const pool = fakePool();
  pool.rows.set("jmueller", { strasse: "", plz: "", ort: "", telefon: "0731;1" });
  await withServer(pool, async (base) => {
    assert.equal((await call(base, "/api/vcard-qr", { headers: { "X-Internal-Auth": SECRET } })).status, 401);
    assert.equal((await call(base, "/api/vcard-qr", { headers: authHeaders({ "X-Authentik-Name": "" }) })).status, 400);

    const r = await call(base, "/api/vcard-qr", { headers: authHeaders() });
    assert.equal(r.status, 200);
    assert.equal(r.json.name, "Jörg Müller");
    assert.equal(r.json.phone, "0731;1");
    assert.match(r.json.qr, /^data:image\/png;base64,/);
    assert.match(r.json.vcard, /TEL:0731\\;1/);
  });
});

test("Fehler-Middleware: ein Pool-Fehler wird zu 500 ohne interne Details", async () => {
  const pool = fakePool();
  pool.query = async () => { throw new Error("connection refused at 10.0.0.5:5432"); };
  await withServer(pool, async (base) => {
    const r = await call(base, "/api/profile", { headers: authHeaders() });
    assert.equal(r.status, 500);
    assert.deepEqual(r.json, { error: "Ein interner Fehler ist aufgetreten." });
    assert.doesNotMatch(r.text, /10\.0\.0\.5/);
    assert.equal((await call(base, "/readyz")).status, 503);
  });
});
