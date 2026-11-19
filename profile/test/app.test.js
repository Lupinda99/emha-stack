require("@emha/stack-core/service-auth-testkit").install("profile"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp, validateProfileBody, escapeVcardField, buildVcardQrContent, MAX_FIELD_LEN } = require("../lib/app");

const SECRET = "test-secret";

// Gemockter pg-Pool: merkt sich Profile je Nutzername in einer Map, versteht genau die drei
// SQL-Formen, die lib/app.js absetzt. Kein echter Postgres noetig.
// Re-Audit S4: dazu Mobil, Einwilligungen, Abwesenheit sowie die internen Lesepfade.
const DEFAULTS = { strasse: "", plz: "", ort: "", telefon: "", mobil: "", signatur_freigabe: false, notfall_freigabe: false, abwesend_von: null, abwesend_bis: null, vertreter: "", anzeige_name: "", email: "" };
function fakePool({ today = "2026-09-26" } = {}) {
  const rows = new Map();
  const queries = [];
  return {
    rows,
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params });
      const s = sql.trim();
      if (/^SELECT 1$/.test(s)) return { rows: [{ "?column?": 1 }] };
      if (/^INSERT INTO user_profiles/.test(s)) {
        const [username, strasse, plz, ort, telefon, mobil, signatur_freigabe, notfall_freigabe, abwesend_von, abwesend_bis, vertreter, anzeige_name, email] = params;
        rows.set(username, { strasse, plz, ort, telefon, mobil, signatur_freigabe, notfall_freigabe, abwesend_von, abwesend_bis, vertreter, anzeige_name, email });
        return { rows: [], rowCount: 1 };
      }
      if (/^UPDATE user_profiles SET anzeige_name/.test(s)) {
        const row = rows.get(params[0]);
        if (row) Object.assign(row, { anzeige_name: params[1], email: params[2] });
        return { rows: [], rowCount: row ? 1 : 0 };
      }
      if (/WHERE notfall_freigabe/.test(s)) {
        const out = [...rows.entries()]
          .map(([u, r]) => ({ ...DEFAULTS, ...r, authentik_username: u }))
          .filter((r) => r.notfall_freigabe && (r.telefon || r.mobil));
        return { rows: out };
      }
      if (/FROM user_profiles p LEFT JOIN/.test(s)) {
        const out = [...rows.entries()]
          .map(([u, r]) => ({ ...DEFAULTS, ...r, authentik_username: u }))
          .filter((r) => r.abwesend_bis && r.abwesend_bis >= today)
          .map((r) => ({ ...r, vertreter_name: r.vertreter && rows.get(r.vertreter) ? rows.get(r.vertreter).anzeige_name : null }));
        return { rows: out };
      }
      if (/^SELECT .* FROM user_profiles WHERE authentik_username = \$1$/s.test(s)) {
        const row = rows.get(params[0]);
        return { rows: row ? [{ ...DEFAULTS, ...row }] : [] };
      }
      throw new Error(`fakePool: unbekannte Abfrage: ${sql}`);
    },
  };
}

const CUSTOMERS_SECRET = "customers-secret";
function fakeSettings(overrides = {}) {
  const calls = [];
  const events = [{ event: "tickets.assigned", app: "tickets", appLabel: "Service Desk", label: "Ticket mir zugewiesen", audience: "x", mail: true, inapp: true, own: null, inappOwn: null }];
  return {
    calls,
    connected: true,
    async notifications(user) { calls.push(["get", user]); return { ok: true, status: 200, data: { mailConfigured: true, events, apps: {} } }; },
    async setNotifications(user, body) { calls.push(["put", user, body]); return { ok: true, status: 200, data: { events } }; },
    async security(user) { calls.push(["sec", user]); return { ok: true, status: 200, data: { username: user, active: true, lastLogin: "2026-09-25T08:00:00Z", mfa: null } }; },
    async users() { return { ok: true, status: 200, data: { users: [{ username: "jmueller", name: "Jörg", active: true }, { username: "akeller", name: "Anna Keller", active: true }, { username: "alt", name: "Alt", active: false }] } }; },
    ...overrides,
  };
}

async function withServer(pool, fn, opts = {}) {
  const app = createApp({ pool, internalSecret: SECRET, settings: opts.settings || fakeSettings() });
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
  if (typeof headers === "function") headers = headers(path);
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

// Befund 6 (Tiefe-Audit T2) verglich INTERNAL_SECRET mit CUSTOMERS_INTERNAL_SECRET — seit vf-w3b-auth
// gibt es kein Dienst-Geheimnis mehr, die internen Pfade prüfen nur Dienst-Tokens (Test unten).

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
    assert.deepEqual(empty.json, { name: "Jörg Müller", email: "j.mueller@example.test", strasse: "", plz: "", ort: "", telefon: "", mobil: "", signaturFreigabe: false, notfallFreigabe: false, abwesendVon: null, abwesendBis: null, vertreter: "" });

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
    assert.deepEqual(got.json, { name: "Jörg Müller", email: "j.mueller@example.test", strasse: "Königstraße 1", plz: "89073", ort: "Ulm", telefon: "+49 731 123456", mobil: "", signaturFreigabe: false, notfallFreigabe: false, abwesendVon: null, abwesendBis: null, vertreter: "" });
  });
});

// Befund 7 (Tiefe-Audit T2, "GET schreibt"): GET /api/profile führte früher bei JEDEM Aufruf
// anzeige_name/email nach, sobald sie vom Header abwichen -- ein lesender Endpunkt darf nicht
// nebenbei schreiben. Das Nachführen läuft jetzt nur noch in PUT und im Hintergrund-Abgleich
// (lib/directory-sync.js).
test("GET /api/profile schreibt nicht mehr (Befund 7): kein Nachführen von Anzeigename/E-Mail beim Lesen", async () => {
  const pool = fakePool();
  pool.rows.set("jmueller", { anzeige_name: "Veralteter Name", email: "veraltet@x.test" });
  await withServer(pool, async (base) => {
    const before = pool.queries.length;
    const r = await call(base, "/api/profile", { headers: authHeaders() });
    assert.equal(r.status, 200);
    assert.equal(r.json.name, "Jörg Müller", "die Antwort selbst kommt weiterhin frisch aus dem Header");
    const wroteAnything = pool.queries.slice(before).some((q) => /^UPDATE|^INSERT/i.test(q.sql.trim()));
    assert.equal(wroteAnything, false, "GET darf keine Schreib-Abfrage absetzen");
    assert.equal(pool.rows.get("jmueller").anzeige_name, "Veralteter Name", "der veraltete Stand bleibt bis zum nächsten PUT/Abgleich stehen");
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
  const rest = { mobil: "", signaturFreigabe: false, notfallFreigabe: false, abwesendVon: null, abwesendBis: null, vertreter: "" };
  assert.deepEqual(validateProfileBody(undefined), { values: { strasse: "", plz: "", ort: "", telefon: "", ...rest } });
  assert.deepEqual(validateProfileBody({ ort: "Ulm", evil: "x" }), { values: { strasse: "", plz: "", ort: "Ulm", telefon: "", ...rest } });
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

// --- Re-Audit S4: Mein Konto -------------------------------------------------------------------

test("PUT/GET /api/profile: Mobil, Einwilligungen und Abwesenheit; Name/E-Mail aus dem Header", async () => {
  const pool = fakePool();
  await withServer(pool, async (base) => {
    const put = await call(base, "/api/profile", {
      method: "PUT",
      headers: authHeaders(),
      body: { telefon: "0731 1234", mobil: "+49 171 555", signaturFreigabe: true, notfallFreigabe: true, abwesendVon: "2026-10-01", abwesendBis: "2026-10-05", vertreter: "akeller" },
    });
    assert.equal(put.status, 200, JSON.stringify(put.json));
    const row = pool.rows.get("jmueller");
    assert.equal(row.anzeige_name, "Jörg Müller");
    assert.equal(row.email, "j.mueller@example.test");
    const got = await call(base, "/api/profile", { headers: authHeaders() });
    assert.equal(got.json.mobil, "+49 171 555");
    assert.equal(got.json.signaturFreigabe, true);
    assert.equal(got.json.notfallFreigabe, true);
    assert.equal(got.json.abwesendVon, "2026-10-01");
    assert.equal(got.json.vertreter, "akeller");
  });
});

test("validateProfileBody: Abwesenheit und Vertretung werden ablehnend geprüft", () => {
  assert.match(validateProfileBody({ abwesendVon: "2026-10-01" }).error, /Beginn und Ende/);
  assert.match(validateProfileBody({ abwesendVon: "2026-10-05", abwesendBis: "2026-10-01" }).error, /vor dem Beginn/);
  assert.match(validateProfileBody({ abwesendVon: "2026-02-30", abwesendBis: "2026-03-01" }).error, /JJJJ-MM-TT/);
  assert.match(validateProfileBody({ abwesendVon: "2026-01-01", abwesendBis: "2027-06-01" }).error, /höchstens/);
  assert.match(validateProfileBody({ vertreter: "akeller" }).error, /Zeitraum/);
  assert.match(validateProfileBody({ abwesendVon: "2026-10-01", abwesendBis: "2026-10-02", vertreter: "jmueller" }, {}, { self: "jmueller" }).error, /selbst/);
  assert.match(validateProfileBody({ abwesendVon: "2026-10-01", abwesendBis: "2026-10-02", vertreter: "a b" }).error, /Benutzername/);
  assert.match(validateProfileBody({ signaturFreigabe: "ja" }).error, /ja\/nein/);
  assert.match(validateProfileBody({ mobil: "handy" }).error, /Mobilnummer/);
  assert.equal(validateProfileBody({ abwesendVon: "", abwesendBis: "" }).values.abwesendVon, null);
});

test("interne Lesepfade: nur mit Dienst-Token des erlaubten Absenders (sonst 404), liefern nur Freigegebenes", async () => {
  const pool = fakePool();
  pool.rows.set("jmueller", { telefon: "0731 1", mobil: "0171 2", signatur_freigabe: false, notfall_freigabe: true, anzeige_name: "Jörg Müller", email: "j@x.test", abwesend_von: "2026-09-20", abwesend_bis: "2026-09-30", vertreter: "akeller" });
  pool.rows.set("akeller", { telefon: "0731 9", mobil: "", signatur_freigabe: true, notfall_freigabe: false, anzeige_name: "Anna Keller", email: "a@x.test", abwesend_von: "2026-09-01", abwesend_bis: "2026-09-10", vertreter: "" });
  await withServer(pool, async (base) => {
    // Dienst-Token je Pfad: Profile/Abwesenheiten nur tickets, Notfallkontakte nur emergency.
    const H = (p) => require("@emha/stack-core/service-auth-testkit").headers(/staff-contacts/.test(p) ? "emergency" : "tickets", "profile");
    assert.equal((await call(base, "/api/internal/profiles/jmueller")).status, 404);
    assert.equal((await call(base, "/api/internal/profiles/jmueller", { headers: { "X-Internal-Auth": SECRET } })).status, 404, "App-Geheimnis öffnet die internen Pfade nicht");
    assert.equal((await call(base, "/api/internal/profiles/jmueller", { headers: { "X-Internal-Auth": CUSTOMERS_SECRET } })).status, 404, "altes Kundenstamm-Geheimnis allein öffnet nichts");
    assert.equal((await call(base, "/api/internal/profiles/jmueller", { headers: require("@emha/stack-core/service-auth-testkit").headers("emergency", "profile") })).status, 404, "fremder Absender");

    let r = await call(base, "/api/internal/profiles/jmueller", { headers: H });
    assert.deepEqual(r.json, { username: "jmueller", telefon: "", mobil: "", freigegeben: false }, "ohne Signatur-Freigabe keine Nummern");
    r = await call(base, "/api/internal/profiles/akeller", { headers: H });
    assert.deepEqual(r.json, { username: "akeller", telefon: "0731 9", mobil: "", freigegeben: true });
    r = await call(base, "/api/internal/profiles/unbekannt", { headers: H });
    assert.equal(r.json.freigegeben, false);

    r = await call(base, "/api/internal/staff-contacts", { headers: H });
    assert.deepEqual(r.json.contacts.map((c) => c.username), ["jmueller"], "nur mit Notfall-Freigabe");
    assert.equal(r.json.contacts[0].mobil, "0171 2");

    r = await call(base, "/api/internal/absences", { headers: H });
    assert.deepEqual(r.json.absences, [{ username: "jmueller", name: "Jörg Müller", von: "2026-09-20", bis: "2026-09-30", vertreter: "akeller", vertreterName: "Anna Keller" }], "abgelaufene Abwesenheit fällt weg");
  });
});

// T-P1 (Tiefe-Audit T2, Befund 5): ein in Authentik deaktiviertes Konto ("alt", active:false in
// fakeSettings) darf weder als Notfallkontakt noch als Vertretung erscheinen -- unabhängig davon,
// ob sein profile-Datensatz selbst schon geleert wurde (das macht lib/directory-sync.js separat).
test("T-P1: Ausgeschiedene (in Authentik deaktiviert) erscheinen nicht als Notfallkontakt oder als Vertretung", async () => {
  const pool = fakePool();
  pool.rows.set("jmueller", { telefon: "0731 1", mobil: "0171 2", notfall_freigabe: true, anzeige_name: "Jörg Müller", email: "j@x.test", abwesend_von: "2026-09-20", abwesend_bis: "2026-09-30", vertreter: "alt" });
  pool.rows.set("alt", { telefon: "0731 9", mobil: "0171 9", notfall_freigabe: true, anzeige_name: "Alt", email: "alt@x.test", abwesend_von: "2026-09-01", abwesend_bis: "2026-09-10", vertreter: "" });
  await withServer(pool, async (base) => {
    // Dienst-Token je Pfad: Profile/Abwesenheiten nur tickets, Notfallkontakte nur emergency.
    const H = (p) => require("@emha/stack-core/service-auth-testkit").headers(/staff-contacts/.test(p) ? "emergency" : "tickets", "profile");
    let r = await call(base, "/api/internal/staff-contacts", { headers: H });
    assert.deepEqual(r.json.contacts.map((c) => c.username), ["jmueller"], "'alt' bleibt draußen, obwohl notfall_freigabe gesetzt ist");

    r = await call(base, "/api/internal/absences", { headers: H });
    assert.equal(r.json.absences.length, 1, "die Abwesenheit der ausgeschiedenen Person 'alt' selbst fällt weg");
    assert.equal(r.json.absences[0].username, "jmueller");
    assert.equal(r.json.absences[0].vertreter, null, "ein ausgeschiedener Vertreter wird nicht mehr genannt");
    assert.equal(r.json.absences[0].vertreterName, null);
  });
});

test("T-P1: ohne settings-Verbindung liefern staff-contacts/absences leer statt ungeprüft (fail-closed)", async () => {
  const pool = fakePool();
  pool.rows.set("jmueller", { telefon: "0731 1", mobil: "0171 2", notfall_freigabe: true, anzeige_name: "Jörg Müller", abwesend_bis: "2026-09-30" });
  const offline = fakeSettings({ async users() { return { ok: false, reason: "nicht-erreichbar" }; } });
  await withServer(pool, async (base) => {
    // Dienst-Token je Pfad: Profile/Abwesenheiten nur tickets, Notfallkontakte nur emergency.
    const H = (p) => require("@emha/stack-core/service-auth-testkit").headers(/staff-contacts/.test(p) ? "emergency" : "tickets", "profile");
    assert.deepEqual((await call(base, "/api/internal/staff-contacts", { headers: H })).json, { contacts: [] });
    assert.deepEqual((await call(base, "/api/internal/absences", { headers: H })).json, { absences: [] });
  }, { settings: offline });
});

test("Benachrichtigungen: Weitergabe an settings immer für den Header-Nutzer, Eingabe vorab geprüft", async () => {
  const pool = fakePool();
  const settings = fakeSettings();
  await withServer(pool, async (base) => {
    let r = await call(base, "/api/notifications", { headers: authHeaders() });
    assert.equal(r.status, 200);
    assert.equal(r.json.events[0].event, "tickets.assigned");
    assert.equal(r.json.email, "j.mueller@example.test");
    r = await call(base, "/api/notifications?user=akeller", { method: "PUT", headers: authHeaders(), body: { "inapp:tickets.assigned": false } });
    assert.equal(r.status, 200);
    assert.deepEqual(settings.calls.at(-1), ["put", "jmueller", { "inapp:tickets.assigned": false }], "Query-Parameter ändert den Nutzer nicht");
    r = await call(base, "/api/notifications", { method: "PUT", headers: authHeaders(), body: { "tickets.assigned": "ja" } });
    assert.equal(r.status, 400);
    r = await call(base, "/api/notifications", { method: "PUT", headers: authHeaders(), body: [] });
    assert.equal(r.status, 400);
  }, { settings });
});

test("Benachrichtigungen ohne Verbindung zu settings: 503 mit verständlichem Text", async () => {
  const pool = fakePool();
  const settings = fakeSettings({ async notifications() { return { ok: false, reason: "nicht-verbunden" }; } });
  await withServer(pool, async (base) => {
    const r = await call(base, "/api/notifications", { headers: authHeaders() });
    assert.equal(r.status, 503);
    assert.match(r.json.error, /nicht verbunden/);
  }, { settings });
});

test("Sicherheit und Kollegenliste: letzte Anmeldung, MFA unbekannt, Kollegen ohne einen selbst und ohne Inaktive", async () => {
  const pool = fakePool();
  await withServer(pool, async (base) => {
    let r = await call(base, "/api/security", { headers: authHeaders() });
    assert.deepEqual(r.json, { available: true, lastLogin: "2026-09-25T08:00:00Z", active: true, mfa: null });
    r = await call(base, "/api/colleagues", { headers: authHeaders() });
    assert.deepEqual(r.json, { available: true, users: [{ username: "akeller", name: "Anna Keller" }] });
  });
  const offline = fakeSettings({ async security() { return { ok: false, reason: "nicht-erreichbar" }; } });
  await withServer(fakePool(), async (base) => {
    const r = await call(base, "/api/security", { headers: authHeaders() });
    assert.deepEqual(r.json, { available: false, lastLogin: null, mfa: null });
  }, { settings: offline });
});

test("vCard: Mobilnummer als TEL;TYPE=CELL", () => {
  const v = buildVcardQrContent({ name: "N", phone: "1", mobile: "0171", email: "" });
  assert.match(v, /TEL:1\nTEL;TYPE=CELL:0171/);
});

// Durchklick-Rest 2026-09-30 (w0d): unbekannte Adresse im Browser -> freundliche 404-Seite im App-Layout;
// API, Fetch und curl (Accept */*) bekommen weiter JSON.
test("unbekannte Adresse im Browser: 404-Seite im App-Layout, API bleibt JSON", async () => {
  await withServer(fakePool(), async (base) => {
    const html = await fetch(`${base}/gibt-es-nicht`, { headers: authHeaders({ Accept: "text/html,application/xhtml+xml,*/*;q=0.8" }) });
    assert.equal(html.status, 404);
    assert.match(html.headers.get("content-type"), /text\/html/);
    const body = await html.text();
    assert.match(body, /Seite nicht gefunden/);
    assert.doesNotMatch(body, /Cannot GET/);
    const api = await fetch(`${base}/api/gibt-es-nicht`, { headers: authHeaders({ Accept: "application/json" }) });
    assert.equal(api.status, 404);
    assert.equal((await api.json()).error, "Nicht gefunden");
    const curl = await fetch(`${base}/gibt-es-nicht`, { headers: authHeaders({ Accept: "*/*" }) });
    assert.equal(curl.status, 404);
    assert.equal((await curl.json()).error, "Nicht gefunden");
  });
});
