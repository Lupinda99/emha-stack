// API-Tests für agent-api.js gegen eine Wegwerf-Datenbank (Masterplan Kap. 155.14, 156).
//
// Die Pflichtfälle aus Kap. 156: falscher Kunde, falscher Agent, abgelaufenes/verbrauchtes Token,
// wiederholtes Ergebnis, widerrufenes Credential, abgelaufener Befehl, Quarantäne.
// Läuft nur mit TEST_DB=1 (siehe test-db.js); sonst wird die Datei übersprungen.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

// --- Befund 8: Laufwerke normalisieren -----------------------------------------------------
//
// Braucht keine Datenbank und läuft deshalb immer. Der Befund: m.disks landete ungeprüft im
// JSONB, und der Aufräumjob castet daraus (d->>'freeGb')::real. Ein Agent, der "pwn" schickt,
// legte damit die gesamte Aufbewahrung dauerhaft lahm — einschließlich aller Löschungen.
const { normalizeDisks } = require("./rmm/agent-api");

test("Laufwerke: Zahlenfelder werden Zahl oder NULL, nie ein Text", () => {
  const out = normalizeDisks([
    { drive: "C:", freeGb: "pwn", totalGb: 100 },
    { drive: "D:", freeGb: 12.5, totalGb: 200 },
    { drive: "E:", freeGb: "120.5", totalGb: "240" },
    { drive: "F:", freeGb: NaN, totalGb: Infinity },
    { drive: { boese: 1 }, freeGb: { $gt: 1 } },
  ]);
  assert.deepEqual(out[0], { drive: "C:", freeGb: null, totalGb: 100 });
  assert.deepEqual(out[1], { drive: "D:", freeGb: 12.5, totalGb: 200 });
  assert.deepEqual(out[2], { drive: "E:", freeGb: 120.5, totalGb: 240 });
  assert.deepEqual(out[3], { drive: "F:", freeGb: null, totalGb: null });
  assert.equal(typeof out[4].drive, "string");
  assert.equal(out[4].freeGb, null);
});

test("Laufwerke: alles, was kein Objekt-Array ist, fällt weg; höchstens 16 Einträge", () => {
  assert.deepEqual(normalizeDisks(null), []);
  assert.deepEqual(normalizeDisks("C:"), []);
  assert.deepEqual(normalizeDisks({ drive: "C:" }), []);
  assert.deepEqual(normalizeDisks(["C:", 1, null, [1, 2]]), []);
  assert.equal(normalizeDisks(Array.from({ length: 40 }, (_, i) => ({ drive: `D${i}:` }))).length, 16);
});

test("collectedAt: Unbrauchbares und Zukunft werden NULL, gültige Zeit bleibt", () => {
  const { collectedAtOrNull } = require("./rmm/agent-api");
  assert.equal(collectedAtOrNull("kaputt"), null);
  assert.equal(collectedAtOrNull(12345), null);
  assert.equal(collectedAtOrNull(new Date(Date.now() + 86400000).toISOString()), null);
  assert.equal(collectedAtOrNull("2026-09-23T10:00:00Z"), "2026-09-23T10:00:00.000Z");
});

test("Laufwerke: der Laufwerksbuchstabe wird gekürzt und bleibt Text", () => {
  const out = normalizeDisks([{ drive: "X".repeat(500) }]);
  assert.equal(out[0].drive.length, 20);
});

if (!enabled) {
  test("agent-api (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  // Abhängigkeiten erst hier: ohne node_modules bleibt die Datei ladbar (siehe test-db.js).
  const express = require("express");
  const agentApi = require("./rmm/agent-api");
  let db, server, base;
  const audit = [];
  const metricsStub = { inc() {}, observeRequest() {} };

  before(async () => {
    db = await freshDb();
    const app = express();
    agentApi.register(app, {
      pool: db.pool, express,
      deviceMatch: require("./device-match"),
      logAudit: async (_db, entry) => { audit.push(entry); },
      syncSuggestions: require("./sync-suggestions"),
      commandState: require("./rmm/command-state"),
      metrics: metricsStub,
      // Für GET /api/agent/v1/update (AP-3): currentMsi() liest die Datei und hasht sie. Welche
      // Datei das ist, ist für den Test gleichgültig — es geht um den Zugang, nicht um den Inhalt.
      agentFileInfo: (kind) => (kind === "msi" ? { full: __filename, size: 4711, mtime: 1, type: "application/octet-stream", file: "EmhaCollector.msi" } : null),
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const json = (method, path, token, body) =>
    fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  let seq = 0;
  async function customer(name) {
    const { rows } = await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name]);
    return rows[0].id;
  }
  async function profile(customerId, extra = "") {
    const token = agentApi.newToken();
    await db.pool.query(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash ${extra ? ", " + extra.split("=")[0] : ""})
                         VALUES ($1, 'p', $2 ${extra ? ", " + extra.split("=")[1] : ""})`, [customerId, agentApi.sha256(token)]);
    return token;
  }
  async function enroll(customerId, extraBody = {}) {
    seq += 1;
    const token = await profile(customerId);
    const r = await json("POST", "/api/agent/v1/enroll", token, { hostname: `PC-${seq}`, machineGuid: `guid-${seq}`, smbiosUuid: `uuid-${seq}`, ...extraBody });
    assert.equal(r.status, 200);
    return r.json();
  }
  async function queue(customerId, agentId, type = "RUN_METRICS", expires = "1 hour") {
    const { rows } = await db.pool.query(
      `INSERT INTO rmm_commands (customer_id, agent_id, type, expires_at) VALUES ($1, $2, $3, now() + $4::interval) RETURNING id`,
      [customerId, agentId, type, expires]);
    return rows[0].id;
  }

  test("Enrollment: Token nur einmal, wenn max_uses = 1", async () => {
    const c = await customer("A");
    const token = await profile(c, "max_uses=1");
    const first = await json("POST", "/api/agent/v1/enroll", token, { hostname: "X", machineGuid: "g-x", smbiosUuid: "u-x" });
    assert.equal(first.status, 200);
    const second = await json("POST", "/api/agent/v1/enroll", token, { hostname: "Y", machineGuid: "g-y", smbiosUuid: "u-y" });
    assert.equal(second.status, 401);
  });

  // Audit 2026-09-23: max_uses wurde nur lesend geprüft — gleichzeitige Anmeldungen kamen alle durch.
  test("Enrollment: max_uses = 1 hält auch bei gleichzeitigen Anmeldungen", async () => {
    const c = await customer("A2");
    const token = await profile(c, "max_uses=1");
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) => json("POST", "/api/agent/v1/enroll", token, { hostname: `P${i}`, machineGuid: `g-par-${i}`, smbiosUuid: `u-par-${i}` }))
    );
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    const agents = await db.pool.query(`SELECT count(*)::int AS n FROM rmm_agents WHERE customer_id = $1`, [c]);
    assert.equal(agents.rows[0].n, 1);
  });

  test("Enrollment: abgelaufenes Token → 401", async () => {
    const c = await customer("B");
    const token = await profile(c, "expires_at=now() - interval '1 minute'");
    const r = await json("POST", "/api/agent/v1/enroll", token, { hostname: "Z", machineGuid: "g-z", smbiosUuid: "u-z" });
    assert.equal(r.status, 401);
  });

  test("Enrollment verknüpft nur über starke Identität, nie über den Namen allein", async () => {
    const c = await customer("C");
    await db.pool.query(`INSERT INTO general_devices (customer_id, name, machine_guid) VALUES ($1, 'STARK', 'GUID-STARK')`, [c]);
    await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'NURNAME')`, [c]);
    const strong = await json("POST", "/api/agent/v1/enroll", await profile(c), { hostname: "anders", machineGuid: "guid-stark", smbiosUuid: "u-1" });
    assert.equal((await strong.json()).deviceLinked, true);
    const weak = await json("POST", "/api/agent/v1/enroll", await profile(c), { hostname: "NURNAME", machineGuid: "guid-neu", smbiosUuid: "u-2" });
    assert.equal((await weak.json()).deviceLinked, false);
  });

  test("Agent von Kunde A sieht Befehle von Kunde B nicht", async () => {
    const a = await enroll(await customer("D1")), b = await enroll(await customer("D2"));
    const bAgent = (await db.pool.query(`SELECT customer_id FROM rmm_agents WHERE id = $1`, [b.agentId])).rows[0];
    await queue(bAgent.customer_id, b.agentId);
    const r = await json("GET", "/api/agent/v1/commands", a.credential);
    assert.deepEqual((await r.json()).commands, []);
  });

  test("Ergebnis für fremden Befehl → 404, kein Orakel", async () => {
    const a = await enroll(await customer("E1")), b = await enroll(await customer("E2"));
    const bAgent = (await db.pool.query(`SELECT customer_id FROM rmm_agents WHERE id = $1`, [b.agentId])).rows[0];
    const id = await queue(bAgent.customer_id, b.agentId);
    const r = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, { resultId: "x", status: "success" });
    assert.equal(r.status, 404);
    const still = (await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0];
    assert.equal(still.status, "queued");
  });

  test("abgelaufener Befehl wird nicht zugestellt und steht danach auf expired", async () => {
    const c = await customer("F");
    const a = await enroll(c);
    const id = await queue(c, a.agentId, "REBOOT", "-1 minute");
    const r = await json("GET", "/api/agent/v1/commands", a.credential);
    assert.deepEqual((await r.json()).commands, []);
    assert.equal((await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status, "expired");
  });

  test("gleiche resultId ändert nichts; abgeschlossen ist final", async () => {
    const c = await customer("G");
    const a = await enroll(c);
    const id = await queue(c, a.agentId);
    await json("GET", "/api/agent/v1/commands", a.credential);
    const ok = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, { resultId: "r1", status: "success", exitCode: 0, output: "fertig" });
    assert.equal(ok.status, 200);
    const dup = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, { resultId: "r1", status: "success", exitCode: 7 });
    assert.equal((await dup.json()).duplicate, true);
    assert.equal((await db.pool.query(`SELECT exit_code FROM rmm_commands WHERE id = $1`, [id])).rows[0].exit_code, 0);
    const back = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, { resultId: "r2", status: "running" });
    assert.equal(back.status, 409);
  });

  // --- Warnung als eigener Zustand (vorbereitet für die nächste signierte Agent-Version) -------
  //
  // Skriptbibliothekskonvention (docs/module/doku.md): Exit 0/1/2 = ok/Warnung/Fehler. Ein alter
  // Agent kennt nur success/failed und meldet Exitcode 1 als "failed" — der Server ordnet das für
  // RUN_SCRIPT-Befehle serverseitig als "warning" ein (normalizeResultStatus).

  test("Skript, Exitcode 1, alter Agent meldet 'failed': der Server macht daraus 'warning'", async () => {
    const c = await customer("W1");
    const a = await enroll(c);
    const id = await queue(c, a.agentId, "RUN_SCRIPT", "1 hour");
    await json("GET", "/api/agent/v1/commands", a.credential);
    const r = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential,
      { resultId: "w1", status: "failed", exitCode: 1, output: "ERGEBNIS: Warnung\nDetails: Speicher knapp" });
    assert.equal(r.status, 200);
    const row = (await db.pool.query(`SELECT status, exit_code, finished_at FROM rmm_commands WHERE id = $1`, [id])).rows[0];
    assert.equal(row.status, "warning");
    assert.equal(row.exit_code, 1);
    assert.notEqual(row.finished_at, null); // ein finaler Zustand schließt den Befehl ab wie success/failed
  });

  test("Skript, Exitcode 1, neuer Agent meldet 'warning' direkt: reines Durchreichen", async () => {
    const c = await customer("W2");
    const a = await enroll(c);
    const id = await queue(c, a.agentId, "RUN_SCRIPT", "1 hour");
    await json("GET", "/api/agent/v1/commands", a.credential);
    const r = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential,
      { resultId: "w2", status: "warning", exitCode: 1, output: "ERGEBNIS: Warnung" });
    assert.equal(r.status, 200);
    assert.equal((await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status, "warning");
  });

  test("Skript-Exitcode 2 bleibt 'failed'; ein von Hand eingegebener PowerShell-Befehl mit Exitcode 1 bleibt 'failed'", async () => {
    const c = await customer("W3");
    const a = await enroll(c);
    const idScript = await queue(c, a.agentId, "RUN_SCRIPT", "1 hour");
    const idShell = await queue(c, a.agentId, "RUN_POWERSHELL", "1 hour");
    await json("GET", "/api/agent/v1/commands", a.credential);
    await json("POST", `/api/agent/v1/commands/${idScript}/result`, a.credential,
      { resultId: "w3a", status: "failed", exitCode: 2, output: "ERGEBNIS: Fehler" });
    await json("POST", `/api/agent/v1/commands/${idShell}/result`, a.credential,
      { resultId: "w3b", status: "failed", exitCode: 1, output: "kaputt" });
    assert.equal((await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [idScript])).rows[0].status, "failed");
    assert.equal((await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [idShell])).rows[0].status, "failed");
  });

  test("Quarantäne: Heartbeat ja, Befehle nein", async () => {
    const c = await customer("H");
    const a = await enroll(c);
    await queue(c, a.agentId);
    await db.pool.query(`UPDATE rmm_agents SET status = 'quarantined' WHERE id = $1`, [a.agentId]);
    const hb = await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.0.0" });
    assert.equal(hb.status, 200);
    assert.equal((await hb.json()).quarantined, true);
    const cmds = await json("GET", "/api/agent/v1/commands", a.credential);
    assert.deepEqual((await cmds.json()).commands, []);
  });

  test("widerrufenes Credential → 401 überall", async () => {
    const c = await customer("I");
    const a = await enroll(c);
    await db.pool.query(`UPDATE rmm_agents SET status = 'revoked' WHERE id = $1`, [a.agentId]);
    for (const [m, p, b] of [["POST", "/api/agent/v1/heartbeat", {}], ["GET", "/api/agent/v1/commands"], ["POST", "/api/agent/v1/metrics", {}]]) {
      assert.equal((await json(m, p, a.credential, b)).status, 401, `${m} ${p}`);
    }
  });

  test("Inventar erzeugt Vorschläge nur am verknüpften Gerät und schreibt nichts", async () => {
    const c = await customer("J");
    await db.pool.query(`INSERT INTO general_devices (customer_id, name, ip_adresse, machine_guid) VALUES ($1, 'PC-INV', '10.0.0.1', 'GUID-INV')`, [c]);
    const a = await enroll(c, { machineGuid: "guid-inv" });
    const r = await json("POST", "/api/agent/v1/inventory", a.credential, {
      scriptVersion: 3, collector: { version: "2.0.0" }, server: { hostname: "PC-INV", ipAddresses: ["10.0.0.9"], os: "Windows 11" }, users: [], computers: [],
    });
    assert.equal((await r.json()).suggestions, 2);
    const dev = (await db.pool.query(`SELECT ip_adresse, os FROM general_devices WHERE machine_guid = 'GUID-INV'`)).rows[0];
    assert.equal(dev.ip_adresse, "10.0.0.1");   // nichts überschrieben
    assert.equal(dev.os, "");
  });

  // --- Befund 4: Wiederanmeldung ist eine Übernahme ---------------------------------------

  test("gesperrter Agent wird durch Wiederanmeldung NIE wieder aktiv", async () => {
    const c = await customer("L");
    const a = await enroll(c, { machineGuid: "guid-rev", smbiosUuid: "uuid-rev" });
    await db.pool.query(`UPDATE rmm_agents SET status = 'revoked', revoked_at = now() WHERE id = $1`, [a.agentId]);
    const r = await json("POST", "/api/agent/v1/enroll", await profile(c), {
      hostname: "PC-REV", machineGuid: "guid-rev", smbiosUuid: "uuid-rev",
    });
    assert.equal(r.status, 403);
    const row = (await db.pool.query(`SELECT status, credential_hash FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    assert.equal(row.status, "revoked");
    // Das alte Credential ist unangetastet — und bleibt wegen der Sperre trotzdem ungültig.
    assert.equal(row.credential_hash, agentApi.sha256(a.credential));
  });

  test("Wiederanmeldung auf eine lebende Identität tauscht nichts, sondern wartet auf Freigabe", async () => {
    const c = await customer("M");
    const a = await enroll(c, { machineGuid: "guid-live", smbiosUuid: "uuid-live" });
    await db.pool.query(`UPDATE rmm_agents SET last_seen_at = now() WHERE id = $1`, [a.agentId]);
    const r = await json("POST", "/api/agent/v1/enroll", await profile(c), {
      hostname: "PC-LIVE-NEU", machineGuid: "guid-live", smbiosUuid: "uuid-live",
    });
    assert.equal(r.status, 202);
    const body = await r.json();
    assert.equal(body.pendingApproval, true);

    // Der bestehende Agent behält seinen Zugang …
    const row = (await db.pool.query(`SELECT credential_hash, hostname FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    assert.equal(row.credential_hash, agentApi.sha256(a.credential));
    assert.notEqual(row.hostname, "PC-LIVE-NEU");
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).status, 200);
    // … und das neu ausgegebene Credential ist wirkungslos, solange niemand freigegeben hat —
    // als 429 mit Retry-After, damit der Agent nicht in die Stundenpause eines 401 fällt.
    const waiting = await json("POST", "/api/agent/v1/heartbeat", body.credential, {});
    assert.equal(waiting.status, 429);
    assert.equal(waiting.headers.get("retry-after"), "60");

    const pend = (await db.pool.query(`SELECT * FROM rmm_agent_reenrollments WHERE agent_id = $1`, [a.agentId])).rows;
    assert.equal(pend.length, 1);
    assert.equal(pend[0].status, "pending");
    assert.equal(pend[0].credential_hash, agentApi.sha256(body.credential));
  });

  test("ein wiederholt anfragender Collector erzeugt genau eine offene Anfrage", async () => {
    const c = await customer("N");
    const a = await enroll(c, { machineGuid: "guid-rep", smbiosUuid: "uuid-rep" });
    await db.pool.query(`UPDATE rmm_agents SET last_seen_at = now() WHERE id = $1`, [a.agentId]);
    let last;
    for (let i = 0; i < 3; i++) {
      const r = await json("POST", "/api/agent/v1/enroll", await profile(c), {
        hostname: "PC-REP", machineGuid: "guid-rep", smbiosUuid: "uuid-rep",
      });
      assert.equal(r.status, 202);
      last = await r.json();
    }
    const pend = (await db.pool.query(
      `SELECT credential_hash FROM rmm_agent_reenrollments WHERE agent_id = $1 AND status = 'pending'`, [a.agentId])).rows;
    assert.equal(pend.length, 1);
    assert.equal(pend[0].credential_hash, agentApi.sha256(last.credential));
  });

  test("eine längst stille Identität darf ohne Rückfrage neu registrieren — mit eigenem Verlaufseintrag", async () => {
    const c = await customer("O");
    const a = await enroll(c, { machineGuid: "guid-alt", smbiosUuid: "uuid-alt" });
    await db.pool.query(`UPDATE rmm_agents SET last_seen_at = now() - interval '5 days' WHERE id = $1`, [a.agentId]);
    audit.length = 0;
    const r = await json("POST", "/api/agent/v1/enroll", await profile(c), {
      hostname: "PC-ALT-NEU", machineGuid: "guid-alt", smbiosUuid: "uuid-alt",
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.agentId, a.agentId);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", body.credential, {})).status, 200);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).status, 401);
    assert.equal(audit.some((e) => e.action === "credential-rotated"), true);
  });

  test("Kunde/Standort kommen nie aus dem Body (155.3)", async () => {
    const c1 = await customer("K1"), c2 = await customer("K2");
    const a = await enroll(c1);
    await json("POST", "/api/agent/v1/inventory", a.credential, { scriptVersion: 3, server: { hostname: "X" }, customer_id: c2, customerId: c2 });
    const up = (await db.pool.query(`SELECT customer_id FROM rmm_inventory_uploads WHERE agent_id = $1`, [a.agentId])).rows[0];
    assert.equal(up.customer_id, c1);
  });

  // --- AP-2: Notaus über das Flag agent_commands (Sicherheitsbericht 1.18) ------------------
  //
  // Die Prüfung sitzt im AUSLIEFERPFAD, nicht beim Anlegen. Deshalb legen diese Tests ihre Befehle
  // direkt in die Tabelle (wie die übrigen auch) und schalten danach um — genau der Fall, den die
  // bisherige Auswertung in server.js nicht abdeckte.

  async function setFlag(scope, scopeId, enabled) {
    if (scope === "global") {
      await db.pool.query(`UPDATE rmm_feature_flags SET enabled = $1 WHERE flag = 'agent_commands' AND scope = 'global'`, [enabled]);
    } else {
      await db.pool.query(
        // Der eindeutige Index aus Migration 010 ist PARTIELL (WHERE scope_id IS NOT NULL) —
        // ohne dieselbe Bedingung im Konfliktziel findet Postgres ihn nicht.
        `INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('agent_commands', $1, $2, $3)
         ON CONFLICT (flag, scope, scope_id) WHERE scope_id IS NOT NULL DO UPDATE SET enabled = EXCLUDED.enabled`,
        [scope, scopeId, enabled]
      );
    }
  }
  async function clearFlags() {
    await db.pool.query(`DELETE FROM rmm_feature_flags WHERE flag = 'agent_commands' AND scope <> 'global'`);
    await setFlag("global", null, true);
  }

  test("Migration 017 setzt agent_commands global auf an", async () => {
    const { rows } = await db.pool.query(`SELECT enabled FROM rmm_feature_flags WHERE flag = 'agent_commands' AND scope = 'global'`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].enabled, true);
  });

  test("Notaus global: ein aktiver Agent bekommt keine Befehle mehr und meldet Quarantäne", async () => {
    const c = await customer("NA1");
    const a = await enroll(c);
    const id = await queue(c, a.agentId);
    try {
      await setFlag("global", null, false);
      const cmds = await json("GET", "/api/agent/v1/commands", a.credential);
      assert.deepEqual((await cmds.json()).commands, []);
      const hb = await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.0.0" });
      const body = await hb.json();
      assert.equal(body.quarantined, true);
      assert.equal(body.commandsHalted, true);
      // Melden bleibt erlaubt — ein angehaltener Agent ist kein stummer Agent.
      assert.equal((await json("POST", "/api/agent/v1/metrics", a.credential, {})).status < 400, true);
      // Und der Befehl steht noch da: der Notaus verwirft nichts, er hält an.
      assert.equal((await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status, "queued");
    } finally {
      await clearFlags();
    }
    const again = await json("GET", "/api/agent/v1/commands", a.credential);
    assert.equal((await again.json()).commands.length, 1);
  });

  test("Notaus je Kunde trifft nur dessen Agenten", async () => {
    const c1 = await customer("NA2"), c2 = await customer("NA3");
    const a1 = await enroll(c1), a2 = await enroll(c2);
    await queue(c1, a1.agentId);
    await queue(c2, a2.agentId);
    try {
      await setFlag("customer", c1, false);
      assert.deepEqual((await (await json("GET", "/api/agent/v1/commands", a1.credential)).json()).commands, []);
      assert.equal((await (await json("GET", "/api/agent/v1/commands", a2.credential)).json()).commands.length, 1);
      assert.equal((await (await json("POST", "/api/agent/v1/heartbeat", a2.credential, {})).json()).commandsHalted, false);
    } finally {
      await clearFlags();
    }
  });

  // Befund A5 (Review 1): der Notaus ist ein Veto. Eine engere Zeile mit enabled = true darf
  // einen globalen Halt NICHT aufheben — sonst liefe ein Kunde weiter, für den irgendwann einmal
  // jemand eine Ausnahme angelegt hat, und niemand würde es merken.
  test("Notaus je Gerät: ein AUS gewinnt, ein engeres AN hebt den globalen Halt nicht auf", async () => {
    const c = await customer("NA4");
    await db.pool.query(`INSERT INTO general_devices (customer_id, name, machine_guid) VALUES ($1, 'NOTAUS-PC', 'GUID-NOTAUS')`, [c]);
    const a = await enroll(c, { machineGuid: "guid-notaus" });
    const dev = (await db.pool.query(`SELECT general_device_id FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].general_device_id;
    assert.notEqual(dev, null);
    await queue(c, a.agentId);
    try {
      // Nur das Gerät angehalten, global an → dieses Gerät steht.
      await setFlag("device", dev, false);
      assert.deepEqual((await (await json("GET", "/api/agent/v1/commands", a.credential)).json()).commands, []);
      // Global angehalten, dieses Gerät ausdrücklich „an" → steht trotzdem.
      await setFlag("device", dev, true);
      await setFlag("global", null, false);
      assert.deepEqual((await (await json("GET", "/api/agent/v1/commands", a.credential)).json()).commands, []);
      assert.equal((await (await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).json()).commandsHalted, true);
    } finally {
      await clearFlags();
    }
    assert.equal((await (await json("GET", "/api/agent/v1/commands", a.credential)).json()).commands.length, 1);
  });

  test("eine Flag-Zeile ohne scope_id hebt den globalen Notaus nicht auf", async () => {
    const c = await customer("NA5");
    const a = await enroll(c);
    await queue(c, a.agentId);
    try {
      await setFlag("global", null, false);
      // Von Hand angelegt: das Schema erlaubt es (scope_id ist nullable), und früher passte so
      // eine Zeile wegen Number(null) === Number(null) auf jeden Kontext (Befund A8).
      await db.pool.query(
        `INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('agent_commands','customer',NULL,true)`);
      assert.deepEqual((await (await json("GET", "/api/agent/v1/commands", a.credential)).json()).commands, []);
    } finally {
      await clearFlags();
    }
  });

  // --- AP-4: Zeitgrenzen (Sicherheitsbericht 1.11/1.13) ---------------------------------------

  test("ein running-Zombie läuft nach der Karenz ab und gibt die Reboot-Bremse frei", async () => {
    const c = await customer("ZO1");
    const a = await enroll(c);
    const id = await queue(c, a.agentId, "REBOOT", "1 hour");
    await db.pool.query(`UPDATE rmm_commands SET status = 'running', delivered_at = now() WHERE id = $1`, [id]);

    // Noch innerhalb der Karenz: abgelaufen, aber noch keine 15 Minuten — bleibt running, sonst
    // würde ein erfolgreicher Neustart regelmäßig als "expired" verbucht, kurz bevor sein
    // Ergebnis eintrifft.
    await db.pool.query(`UPDATE rmm_commands SET expires_at = now() - interval '5 minutes' WHERE id = $1`, [id]);
    await json("GET", "/api/agent/v1/commands", a.credential);
    assert.equal((await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status, "running");

    // Nach der Karenz: expired.
    await db.pool.query(`UPDATE rmm_commands SET expires_at = now() - interval '30 minutes' WHERE id = $1`, [id]);
    await json("GET", "/api/agent/v1/commands", a.credential);
    const row = (await db.pool.query(`SELECT status, finished_at FROM rmm_commands WHERE id = $1`, [id])).rows[0];
    assert.equal(row.status, "expired");
    assert.notEqual(row.finished_at, null);

    // Die Bremse in server.js zählt ('queued','delivered','running') je Kunde — danach 0.
    const open = await db.pool.query(
      `SELECT count(*)::int AS n FROM rmm_commands WHERE customer_id = $1 AND type = 'REBOOT' AND status IN ('queued','delivered','running')`, [c]);
    assert.equal(open.rows[0].n, 0);
  });

  test("der Hintergrundjob räumt auch ohne Poll auf — der tote Agent fragt nie wieder", async () => {
    const monitor = require("./rmm/rmm-monitor");
    const c = await customer("ZO2");
    const a = await enroll(c);
    const id = await queue(c, a.agentId, "RESTART_SERVICE", "1 hour");
    await db.pool.query(
      `UPDATE rmm_commands SET status = 'running', expires_at = now() - interval '30 minutes' WHERE id = $1`, [id]);
    const n = await monitor.expireStaleCommands(db.pool);
    assert.equal(n >= 1, true);
    assert.equal((await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status, "expired");
  });

  // --- AP-5: Abmeldung bei der Deinstallation (Sicherheitsbericht 1.19) -----------------------

  test("deregister: Agent ist disabled, offene Befehle abgebrochen, danach überall 401", async () => {
    const c = await customer("DE1");
    const a = await enroll(c);
    const id = await queue(c, a.agentId);
    const r = await json("POST", "/api/agent/v1/deregister", a.credential, {});
    assert.equal(r.status, 200);
    assert.equal((await r.json()).cancelledCommands, 1);

    const agent = (await db.pool.query(`SELECT status FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    assert.equal(agent.status, "disabled");
    assert.equal((await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status, "cancelled");
    assert.equal(audit.some((e) => e.action === "deregistered" && e.agentId === a.agentId), true);

    // Danach ist das Credential wertlos — und ein zweiter Aufruf (Deinstallation wiederholt)
    // scheitert freundlich, statt irgendetwas kaputt zu machen.
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).status, 401);
    assert.equal((await json("POST", "/api/agent/v1/deregister", a.credential, {})).status, 401);
    const creds = (await db.pool.query(
      `SELECT count(*)::int AS n FROM rmm_agent_credentials WHERE agent_id = $1 AND (valid_until IS NULL OR valid_until > now())`, [a.agentId]));
    assert.equal(creds.rows[0].n, 0);
  });

  test("nach der Abmeldung darf derselbe Rechner neu installiert werden, gesperrt bleibt gesperrt", async () => {
    const c = await customer("DE2");
    const a = await enroll(c, { hostname: "PC-RE", machineGuid: "guid-re", smbiosUuid: "uuid-re" });
    assert.equal((await json("POST", "/api/agent/v1/deregister", a.credential, {})).status, 200);
    const again = await json("POST", "/api/agent/v1/enroll", await profile(c), { hostname: "PC-RE", machineGuid: "guid-re", smbiosUuid: "uuid-re" });
    assert.equal(again.status, 200);
    const body = await again.json();
    assert.equal(body.agentId, a.agentId);
    // Auch ohne Freigabepflicht des Profils: eine abgemeldete Identität kommt erst nach Freigabe
    // zurück (wer Token und MachineGuid kennt, soll kein abgebautes Gerät still übernehmen).
    assert.equal(body.pendingApproval, true);
    const row = (await db.pool.query(`SELECT status, approval_pending_at FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    assert.equal(row.status, "quarantined");
    assert.ok(row.approval_pending_at);

    await db.pool.query(`UPDATE rmm_agents SET status = 'revoked' WHERE id = $1`, [a.agentId]);
    const locked = await json("POST", "/api/agent/v1/enroll", await profile(c), { hostname: "PC-RE", machineGuid: "guid-re", smbiosUuid: "uuid-re" });
    assert.equal(locked.status, 403);
  });

  // --- AP-3: Update-Auskunft über das Agent-Credential ---------------------------------------

  test("/update: ohne Credential 401, mit Credential 200, in Quarantäne weiterhin 200", async () => {
    await db.pool.query(`UPDATE rmm_agent_versions SET current_version = '9.9.9' WHERE id = 1`);
    const c = await customer("UP1");
    const a = await enroll(c);
    assert.equal((await json("GET", "/api/agent/v1/update", "emha_falsch")).status, 401);

    const ok = await json("GET", "/api/agent/v1/update", a.credential);
    assert.equal(ok.status, 200);
    const up = (await ok.json()).update;
    assert.equal(up.version, "9.9.9");
    assert.equal(/^[0-9a-f]{64}$/.test(up.sha256), true);
    // Solange nicht signiert ist, sagt die Antwort das ausdrücklich — der Agent soll nichts
    // installieren, was er nicht prüfen kann.
    assert.equal(up.signed, false);
    assert.equal(up.installable, false);

    await db.pool.query(`UPDATE rmm_agents SET status = 'quarantined' WHERE id = $1`, [a.agentId]);
    assert.equal((await json("GET", "/api/agent/v1/update", a.credential)).status, 200);
    await db.pool.query(`UPDATE rmm_agents SET status = 'revoked' WHERE id = $1`, [a.agentId]);
    assert.equal((await json("GET", "/api/agent/v1/update", a.credential)).status, 401);
    await db.pool.query(`UPDATE rmm_agent_versions SET current_version = '' WHERE id = 1`);
  });

  // --- AP-6: Credential-Rotation mit Überlappung (Sicherheitsbericht 1.4) ---------------------

  test("Migration 018 hat den Bestand übernommen — jedes Credential hat seine Zeile", async () => {
    const c = await customer("RO0");
    const a = await enroll(c);
    const { rows } = await db.pool.query(
      `SELECT credential_hash, valid_until, reason FROM rmm_agent_credentials WHERE agent_id = $1`, [a.agentId]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].credential_hash, agentApi.sha256(a.credential));
    assert.equal(rows[0].valid_until, null);
    assert.equal(rows[0].reason, "enroll");
  });

  test("Rotation: ein altes Credential wird getauscht, das alte gilt noch 48 h", async () => {
    const c = await customer("RO1");
    const a = await enroll(c);
    // Frisch registriert wird nicht rotiert.
    assert.equal((await (await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).json()).rotate, null);

    await db.pool.query(
      `UPDATE rmm_agent_credentials SET valid_from = now() - interval '31 days' WHERE agent_id = $1`, [a.agentId]);
    const hb = await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.0.2" });
    const body = await hb.json();
    assert.equal(typeof body.rotate?.credential, "string");
    assert.notEqual(body.rotate.credential, a.credential);

    // Beide gelten: das neue sofort, das alte noch im Überlappungsfenster.
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", body.rotate.credential, {})).status, 200);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).status, 200);

    const rows = (await db.pool.query(
      `SELECT credential_hash, valid_until, reason FROM rmm_agent_credentials WHERE agent_id = $1 ORDER BY id`, [a.agentId])).rows;
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0].valid_until, null);
    assert.equal(rows[1].valid_until, null);
    assert.equal(rows[1].reason, "rotate");
    // rmm_agents.credential_hash trägt das AKTUELLE — server.js und die Oberfläche lesen die Spalte.
    const col = (await db.pool.query(`SELECT credential_hash FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    assert.equal(col.credential_hash, agentApi.sha256(body.rotate.credential));
    assert.equal(audit.some((e) => e.action === "credential-rotated" && e.agentId === a.agentId && e.actor === "system"), true);

    // Nach Ablauf des Fensters ist das alte wertlos.
    await db.pool.query(
      `UPDATE rmm_agent_credentials SET valid_until = now() - interval '1 minute' WHERE agent_id = $1 AND valid_until IS NOT NULL`, [a.agentId]);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).status, 401);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", body.rotate.credential, {})).status, 200);
  });

  test("Rotation während eines laufenden Befehls verliert kein Ergebnis", async () => {
    const c = await customer("RO2");
    const a = await enroll(c);
    const id = await queue(c, a.agentId, "RUN_INVENTORY", "2 hours");
    await json("GET", "/api/agent/v1/commands", a.credential);
    await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, { resultId: "run-1", status: "running" });

    await db.pool.query(
      `UPDATE rmm_agent_credentials SET valid_from = now() - interval '40 days' WHERE agent_id = $1 AND valid_until IS NULL`, [a.agentId]);
    const rot = (await (await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).json()).rotate;
    assert.equal(typeof rot?.credential, "string");

    // Der laufende Befehl meldet sein Ergebnis noch mit dem ALTEN Credential — genau dafür gibt es
    // das Überlappungsfenster.
    const done = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, {
      resultId: "run-2", status: "success", exitCode: 0, output: "Inventar gesendet",
    });
    assert.equal(done.status, 200);
    const row = (await db.pool.query(`SELECT status, output FROM rmm_commands WHERE id = $1`, [id])).rows[0];
    assert.equal(row.status, "success");
    assert.equal(row.output, "Inventar gesendet");
  });

  // Befund A2 (Review 1): der Fall, den die Überlappung eigentlich abdecken soll. Die erste
  // Fassung bot nur dem AKTUELLEN Credential (valid_until IS NULL) eine Rotation an — meldete
  // sich der Agent danach weiter mit dem alten, bekam er nie wieder ein Angebot und war nach 48
  // Stunden tot.
  test("geht die Antwort mit dem neuen Credential verloren, wird erneut rotiert — der Agent sperrt sich nicht aus", async () => {
    const c = await customer("RO4");
    const a = await enroll(c);
    await db.pool.query(
      `UPDATE rmm_agent_credentials SET valid_from = now() - interval '31 days' WHERE agent_id = $1`, [a.agentId]);

    const first = (await (await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).json()).rotate;
    assert.equal(typeof first?.credential, "string");

    // Der Agent hat es nie gespeichert und meldet sich weiter mit dem alten. Innerhalb der
    // Wiederholungssperre passiert nichts — sonst erzeugte ein dauerhaft schreibunfähiger
    // Rechner im Minutentakt Zeilen und Audit-Einträge.
    assert.equal((await (await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).json()).rotate, null);

    // Nach der Sperre (hier vorgezogen): ein NEUES Angebot. Dasselbe noch einmal zu schicken geht
    // nicht — serverseitig liegt davon nur der Hash.
    await db.pool.query(
      `UPDATE rmm_agent_credentials SET valid_from = valid_from - interval '15 minutes' WHERE agent_id = $1`, [a.agentId]);
    audit.length = 0;
    const second = (await (await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).json()).rotate;
    assert.equal(typeof second?.credential, "string");
    assert.notEqual(second.credential, first.credential);
    assert.equal(audit.some((e) => e.action === "credential-rotated" && /erneut angeboten/.test(e.detail || "")), true);

    // Das nie benutzte Angebot ist sofort entwertet; das vorgelegte hat wieder volle 48 h.
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", first.credential, {})).status, 401);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", second.credential, {})).status, 200);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).status, 200);

    const live = (await db.pool.query(
      `SELECT valid_until FROM rmm_agent_credentials
        WHERE agent_id = $1 AND (valid_until IS NULL OR valid_until > now()) ORDER BY id`, [a.agentId])).rows;
    assert.equal(live.length, 2);                 // das vorgelegte (Überlappung) und das neueste Angebot
    assert.notEqual(live[0].valid_until, null);
    assert.equal(live[1].valid_until, null);
    // Und die Spalte, an der server.js und der Rückfall hängen, trägt das neueste.
    assert.equal(
      (await db.pool.query(`SELECT credential_hash FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].credential_hash,
      agentApi.sha256(second.credential));
  });

  // Befund D5 (Review 2): die Nachreichung darf nicht ewig laufen. Ein Agent, der sein Credential
  // dauerhaft nicht speichern kann, erzeugte sonst alle 10 min eine Credential- UND eine
  // Audit-Zeile und hebelte CREDENTIAL_MAX_AGE_DAYS still aus — die Frist des vorgelegten
  // Credentials wurde ja jedes Mal erneuert.
  test("nach fünf Nachreichungen in 24 h wird nicht weiter rotiert und der Zustand ist sichtbar", async () => {
    const c = await customer("RO5");
    const a = await enroll(c);
    await db.pool.query(
      `UPDATE rmm_agent_credentials SET valid_from = now() - interval '31 days' WHERE agent_id = $1`, [a.agentId]);

    // Fünf Runden „Angebot kommt nie an": jedes Mal die Wiederholungssperre vorziehen.
    const offers = [];
    for (let i = 0; i < 5; i++) {
      const rot = (await (await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).json()).rotate;
      assert.equal(typeof rot?.credential, "string", `Runde ${i + 1}`);
      offers.push(rot.credential);
      await db.pool.query(
        `UPDATE rmm_agent_credentials SET valid_from = valid_from - interval '15 minutes' WHERE agent_id = $1`, [a.agentId]);
    }
    // Die erste war planmäßig, die vier danach nachgereicht.
    const reasons = (await db.pool.query(
      `SELECT reason, count(*)::int AS n FROM rmm_agent_credentials WHERE agent_id = $1 GROUP BY reason`, [a.agentId])).rows;
    assert.equal(reasons.find((r) => r.reason === "nachgereicht").n, 4);

    // Sechste Runde: die Obergrenze greift nicht, weil erst vier Nachreichungen gezählt sind.
    const fifth = (await (await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).json()).rotate;
    assert.equal(typeof fifth?.credential, "string");
    offers.push(fifth.credential);
    await db.pool.query(
      `UPDATE rmm_agent_credentials SET valid_from = valid_from - interval '15 minutes' WHERE agent_id = $1`, [a.agentId]);

    // Jetzt sind es fünf — Schluss.
    audit.length = 0;
    const before = (await db.pool.query(
      `SELECT valid_until FROM rmm_agent_credentials WHERE agent_id = $1 AND credential_hash = $2`,
      [a.agentId, agentApi.sha256(a.credential)])).rows[0].valid_until;

    const hb = await json("POST", "/api/agent/v1/heartbeat", a.credential, {});
    assert.equal(hb.status, 200);                       // melden darf er weiter
    assert.equal((await hb.json()).rotate, null);       // aber kein Angebot mehr

    // Die Frist des vorgelegten Credentials wird NICHT mehr verlängert — genau das macht den
    // Ausfall sichtbar, statt ihn unbegrenzt zu vertagen.
    const after = (await db.pool.query(
      `SELECT valid_until FROM rmm_agent_credentials WHERE agent_id = $1 AND credential_hash = $2`,
      [a.agentId, agentApi.sha256(a.credential)])).rows[0].valid_until;
    assert.equal(new Date(after).getTime(), new Date(before).getTime());

    // Sichtbar: Spalte am Agenten + genau EIN Audit-Eintrag, kein Minutentakt.
    const stalledAt = (await db.pool.query(
      `SELECT credential_rotation_stalled_at FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].credential_rotation_stalled_at;
    assert.notEqual(stalledAt, null);
    assert.equal(audit.filter((e) => e.action === "rotation-stalled").length, 1);

    audit.length = 0;
    await json("POST", "/api/agent/v1/heartbeat", a.credential, {});
    assert.equal(audit.filter((e) => e.action === "rotation-stalled").length, 0);

    // Erholt sich der Agent (er übernimmt eines der Angebote), verschwindet der Zustand wieder.
    const ok = await json("POST", "/api/agent/v1/heartbeat", offers[offers.length - 1], {});
    assert.equal(ok.status, 200);
    assert.equal((await db.pool.query(
      `SELECT credential_rotation_stalled_at FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].credential_rotation_stalled_at, null);
  });

  test("Rückfall: ein Credential ohne Zeile (server.js-Freigabe) kommt herein und wird nachgetragen", async () => {
    const c = await customer("RO3");
    const a = await enroll(c);
    // Genau das tut POST /api/agent-reenrollments/:id/decide in server.js: es schreibt die Spalte.
    const fresh = agentApi.newToken();
    await db.pool.query(`DELETE FROM rmm_agent_credentials WHERE agent_id = $1`, [a.agentId]);
    await db.pool.query(`UPDATE rmm_agents SET credential_hash = $2 WHERE id = $1`, [a.agentId, agentApi.sha256(fresh)]);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", fresh, {})).status, 200);
    const rows = (await db.pool.query(`SELECT reason FROM rmm_agent_credentials WHERE agent_id = $1`, [a.agentId])).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].reason, "nachgetragen");
  });

  // --- AP-8: Massenwiderruf je Enrollment-Profil (Sicherheitsbericht 1.9) ----------------------

  test("Massenwiderruf: die Vorschau ändert nichts, die Ausführung sperrt alle Agenten des Profils", async () => {
    const c = await customer("MW1");
    const token = await profile(c);
    const profileId = (await db.pool.query(`SELECT id FROM rmm_enrollment_profiles WHERE token_hash = $1`, [agentApi.sha256(token)])).rows[0].id;
    const made = [];
    for (let i = 0; i < 3; i++) {
      const r = await json("POST", "/api/agent/v1/enroll", token, { hostname: `MW-${i}`, machineGuid: `g-mw-${i}`, smbiosUuid: `u-mw-${i}` });
      assert.equal(r.status, 200);
      made.push(await r.json());
    }
    await queue(c, made[0].agentId, "REBOOT", "1 hour");

    const preview = await agentApi.revokeAgentsByProfile(db.pool, profileId, { dryRun: true });
    assert.equal(preview.total, 3);
    assert.equal(preview.dryRun, true);
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM rmm_agents WHERE profile_id = $1 AND status = 'revoked'`, [profileId])).rows[0].n, 0);

    const done = await agentApi.revokeAgentsByProfile(db.pool, profileId);
    assert.equal(done.total, 3);
    assert.equal(done.cancelledCommands, 1);
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM rmm_agents WHERE profile_id = $1 AND status = 'revoked'`, [profileId])).rows[0].n, 3);
    for (const m of made) assert.equal((await json("POST", "/api/agent/v1/heartbeat", m.credential, {})).status, 401);

    // Idempotent: ein zweiter Lauf findet nichts mehr und tut nichts.
    assert.equal((await agentApi.revokeAgentsByProfile(db.pool, profileId)).total, 0);
    assert.equal((await agentApi.revokeAgentsByProfile(db.pool, 0, { dryRun: true })).total, 0);
  });

  // --- AP-10: Redaktion (Sicherheitsbericht 1.17) ---------------------------------------------

  test("die Ausgabe wird redigiert, BEVOR sie gespeichert wird", async () => {
    const c = await customer("RD1");
    const a = await enroll(c);
    const id = await queue(c, a.agentId, "RESTART_SERVICE", "1 hour");
    await json("GET", "/api/agent/v1/commands", a.credential);
    await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, {
      resultId: "rd-1", status: "success", exitCode: 0,
      output: "verbunden mit password=Sommer2026! und token emha_AbCdEf0123456789_-XyZabcdefgh",
    });
    const row = (await db.pool.query(`SELECT output FROM rmm_commands WHERE id = $1`, [id])).rows[0];
    assert.equal(row.output.includes("Sommer2026!"), false);
    assert.equal(row.output.includes("emha_AbCdEf"), false);
    assert.match(row.output, /\[entfernt\]/);
  });

  // --- Agent-Ausbau 2026-09-23: Long-Poll, strukturierte Ergebnisse, Richtlinie -----------------

  test("Long-Poll: ein neuer Befehl weckt den wartenden Abruf sofort", async () => {
    const c = await customer("LP1");
    const a = await enroll(c);
    const bus = require("./lib/command-bus");
    const started = Date.now();
    const pending = json("GET", "/api/agent/v1/commands?wait=10", a.credential);
    await new Promise((r) => setTimeout(r, 200));
    const id = await queue(c, a.agentId, "SERVICE_LIST", "5 minutes");
    bus.notifyAgent(a.agentId);
    const r = await pending;
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.ok(Date.now() - started < 5000, "hätte nicht bis zum Ablauf warten dürfen");
    assert.deepEqual(body.commands.map((x) => x.id), [id]);
  });

  test("Long-Poll: ohne Befehl kommt nach Ablauf eine leere Liste, wait ist gedeckelt", async () => {
    const c = await customer("LP2");
    const a = await enroll(c);
    const started = Date.now();
    const r = await json("GET", "/api/agent/v1/commands?wait=1", a.credential);
    assert.deepEqual((await r.json()).commands, []);
    assert.ok(Date.now() - started >= 900);
    assert.equal(agentApi.LONG_POLL_MAX_SECONDS, 25);
  });

  test("Ergebnis: strukturierte Daten nur für Typen mit result, redigiert gespeichert", async () => {
    const c = await customer("RS1");
    const a = await enroll(c);
    const id = await queue(c, a.agentId, "PROCESS_LIST", "5 minutes");
    await json("GET", "/api/agent/v1/commands", a.credential);
    const r = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, {
      resultId: "rs-1", status: "success", exitCode: 0, output: "2 Prozesse",
      data: { processes: [{ pid: 1, name: "a.exe", commandLine: "a.exe --password Geheim99" }, { pid: 2, name: "b.exe" }] },
    });
    assert.equal(r.status, 200);
    const row = (await db.pool.query(`SELECT result FROM rmm_commands WHERE id = $1`, [id])).rows[0];
    assert.equal(row.result.processes.length, 2);
    assert.equal(JSON.stringify(row.result).includes("Geheim99"), false);

    // Ein Typ ohne result bekommt keine Daten, auch wenn der Agent welche schickt.
    const id2 = await queue(c, a.agentId, "RUN_METRICS", "5 minutes");
    await json("GET", "/api/agent/v1/commands", a.credential);
    await json("POST", `/api/agent/v1/commands/${id2}/result`, a.credential, { resultId: "rs-2", status: "success", data: { x: 1 } });
    assert.equal((await db.pool.query(`SELECT result FROM rmm_commands WHERE id = $1`, [id2])).rows[0].result, null);
  });

  test("Ergebnis: lesende Werkzeuge schreiben nur bei Fehlschlag ins Audit", async () => {
    const c = await customer("RS2");
    const a = await enroll(c);
    const before = audit.length;
    const ok = await queue(c, a.agentId, "SERVICE_LIST", "5 minutes");
    const bad = await queue(c, a.agentId, "EVENTLOG_LOGS", "5 minutes");
    await json("GET", "/api/agent/v1/commands", a.credential);
    await json("POST", `/api/agent/v1/commands/${ok}/result`, a.credential, { resultId: "a1", status: "success", data: { services: [] } });
    await json("POST", `/api/agent/v1/commands/${bad}/result`, a.credential, { resultId: "a2", status: "failed", output: "kaputt" });
    const added = audit.slice(before).map((e) => e.action);
    assert.deepEqual(added, ["command-failed"]);
  });

  test("Heartbeat liefert die effektive Richtlinie mit Geräte-Ebene und Rolle", async () => {
    const c = await customer("POL1");
    await db.pool.query(`INSERT INTO general_devices (customer_id, name, machine_guid) VALUES ($1, 'POL-PC', 'GUID-POL')`, [c]);
    const a = await enroll(c, { hostname: "POL-PC", machineGuid: "GUID-POL", os: "Microsoft Windows Server 2022" });
    const dev = (await db.pool.query(`SELECT general_device_id FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].general_device_id;
    assert.ok(dev);
    await db.pool.query(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"scriptsEnabled":true,"metricsSeconds":120}')`, [c]);
    await db.pool.query(`INSERT INTO rmm_policies (scope, general_device_id, settings) VALUES ('device', $1, '{"metricsSeconds":600}')`, [dev]);
    const r = await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.1.0", serviceMode: true });
    const hb = await r.json();
    assert.equal(hb.policy.scriptsEnabled, true);
    assert.equal(hb.intervals.metricsSeconds, 600);
    assert.equal(hb.intervals.pollWaitSeconds, 25);
    assert.equal(hb.role, "windows-server");
    // Rollen-Vorgabe aus Migration 022: Server starten nicht automatisch neu.
    assert.equal(hb.policy.rebootPolicy, "never");
    assert.equal("patchAutoApprove" in hb.policy, false);
  });

  test("Inventar setzt die erkannte Rolle am Agenten", async () => {
    const c = await customer("ROLE1");
    const a = await enroll(c);
    await json("POST", "/api/agent/v1/inventory", a.credential, {
      scriptVersion: 3, collector: { version: "2.1.0" },
      server: { hostname: "DC01", os: "Windows Server 2019 Standard", roles: ["AD-Domain-Services", "DNS"] },
    });
    const row = (await db.pool.query(`SELECT detected_role FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    assert.equal(row.detected_role, "domain-controller");
  });

  // --- Geräte-Ereignisse (Paket P2 timeline, Migration 072) ------------------------------------
  const devEvents = async (agentId) => (await db.pool.query(
    `SELECT kind, summary, detail, general_device_id, customer_id FROM rmm_device_events WHERE agent_id = $1 ORDER BY id`, [agentId])).rows;

  test("Geräte-Ereignisse: Registrierung = Agent installiert, Herzschlag mit neuer Version = Agent aktualisiert", async () => {
    const c = await customer("DEV1");
    const a = await enroll(c, { collectorVersion: "2.7.2" });
    let ev = await devEvents(a.agentId);
    assert.deepEqual(ev.map((e) => e.kind), ["agent.installed"]);
    assert.equal(ev[0].customer_id, c);
    assert.equal(ev[0].summary, "Agent installiert (Version 2.7.2)");
    await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.7.2" });
    assert.equal((await devEvents(a.agentId)).length, 1, "gleiche Version: nichts");
    await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.7.3" });
    ev = await devEvents(a.agentId);
    assert.deepEqual(ev.map((e) => e.kind), ["agent.installed", "agent.updated"]);
    assert.deepEqual(ev[1].detail, { from: "2.7.2", to: "2.7.3" });
  });

  test("Geräte-Ereignisse: Messwerte — erste Meldung merkt nur, dann Neustart, Benutzerwechsel, RAM; kein zusätzlicher Stand ohne Änderung", async () => {
    const c = await customer("DEV2");
    const a = await enroll(c);
    await db.pool.query(`DELETE FROM rmm_device_events WHERE agent_id = $1`, [a.agentId]);
    const m = (o) => json("POST", "/api/agent/v1/metrics", a.credential, { cpuPercent: 3, memPercent: 20, memTotalGb: 7.8, uptimeSeconds: 86400, loggedOnUser: "FIRMA-weber", disks: [{ drive: "C:", freeGb: 50, totalGb: 237.9 }], ...o });
    assert.equal((await m({})).status, 202, "ohne Gerät: Messwerte verworfen, Stand trotzdem gemerkt");
    const state = (await db.pool.query(`SELECT event_metrics_state FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].event_metrics_state;
    assert.equal(state.uptime, 86400);
    assert.equal(state.user, "FIRMA-weber");
    assert.deepEqual(await devEvents(a.agentId), []);
    await m({ uptimeSeconds: 86401 });
    assert.deepEqual(await devEvents(a.agentId), [], "läuft weiter");
    await m({ uptimeSeconds: 60, loggedOnUser: "", memTotalGb: 15.9 });
    const ev = await devEvents(a.agentId);
    assert.deepEqual(ev.map((e) => e.kind), ["device.rebooted", "user.changed", "hardware.changed"]);
    assert.equal(ev[2].detail.field, "memory");
    const at = (await db.pool.query(`SELECT at FROM rmm_device_events WHERE agent_id = $1 AND kind = 'device.rebooted'`, [a.agentId])).rows[0].at;
    assert.ok(Math.abs(Date.now() - 60000 - new Date(at).getTime()) < 30000, "Zeitpunkt = jetzt − Uptime");
  });

  test("Geräte-Ereignisse: Inventar — Name, IP, Betriebssystem, Domäne, Modell gegen den gemerkten Stand", async () => {
    const c = await customer("DEV3");
    const a = await enroll(c);
    await db.pool.query(`DELETE FROM rmm_device_events WHERE agent_id = $1`, [a.agentId]);
    const inv = (srv) => json("POST", "/api/agent/v1/inventory", a.credential, { scriptVersion: 3, collector: { version: "2.7.3" },
      server: { hostname: "PC-ALT", ipAddresses: ["10.0.0.5"], os: "Windows 11 Pro 23H2", domain: "firma.local", manufacturer: "Dell Inc.", model: "OptiPlex 7010", serialNumber: "S1", ...srv } });
    await inv({});
    assert.deepEqual(await devEvents(a.agentId), [], "erste Meldung");
    await inv({});
    assert.deepEqual(await devEvents(a.agentId), [], "gleiches Inventar");
    await inv({ hostname: "PC-NEU", ipAddresses: ["10.0.0.7"], os: "Windows 11 Pro 24H2", domain: "", model: "OptiPlex 7020" });
    assert.deepEqual((await devEvents(a.agentId)).map((e) => e.kind),
      ["device.renamed", "device.ip_changed", "device.os_changed", "device.domain_changed", "hardware.changed"]);
  });

  test("Geräte-Ereignisse: Agent in Quarantäne oder mit offener Freigabe erzeugt keine, merkt aber den Stand", async () => {
    const c = await customer("DEV4");
    const a = await enroll(c);
    await db.pool.query(`DELETE FROM rmm_device_events WHERE agent_id = $1`, [a.agentId]);
    await json("POST", "/api/agent/v1/metrics", a.credential, { uptimeSeconds: 86400, loggedOnUser: "a" });
    await db.pool.query(`UPDATE rmm_agents SET status = 'quarantined' WHERE id = $1`, [a.agentId]);
    await json("POST", "/api/agent/v1/metrics", a.credential, { uptimeSeconds: 30, loggedOnUser: "b" });
    await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "9.9.9" });
    assert.deepEqual(await devEvents(a.agentId), []);
    const st = (await db.pool.query(`SELECT event_metrics_state FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].event_metrics_state;
    assert.equal(st.user, "b", "Stand gemerkt: nach der Freigabe zählen nur echte Änderungen");
    await db.pool.query(`UPDATE rmm_agents SET status = 'active', approval_pending_at = now() WHERE id = $1`, [a.agentId]);
    await json("POST", "/api/agent/v1/metrics", a.credential, { uptimeSeconds: 10, loggedOnUser: "c" });
    assert.deepEqual(await devEvents(a.agentId), []);
  });

  // --- Inventar-Tiefe (Agent 2.9, Migration 080) -----------------------------------------------------------------
  const hwBlock = (over = {}) => ({
    cpu: { name: "Intel(R) Core(TM) i5-11500", cores: 6, logicalProcessors: 12, maxClockMHz: 2712, sockets: 1 },
    memory: { totalGb: 16, slotsTotal: 4, slots: [{ bankLabel: "DIMM 1", capacityGb: 8, speedMHz: 2400, manufacturer: "Samsung", partNumber: "M391A1" },
      { bankLabel: "DIMM 2", capacityGb: 8, speedMHz: 2400, manufacturer: "Samsung", partNumber: "M391A1" }] },
    tpm: { present: true, version: "2.0", ready: true, manufacturer: "INTC" }, secureBoot: true,
    nics: [{ name: "LAN", mac: "50:EB:F6:00:00:01", ipv4: ["10.0.0.9", "kein-ip"], ipv6: [], up: true }],
    notes: { lastLogon: "kein Zugriff (Administratorrechte nötig)" },
    collectedAt: new Date(Date.now() - 60000).toISOString(),
    ...over,
  });

  test("Inventar-Tiefe: Block hardware geprüft gespeichert (Tabelle und Rohinventar); ohne Block bleibt der Stand; abgelehnter Block kostet nur sich", async () => {
    const c = await customer("HW1");
    const a = await enroll(c);
    const inv = (extra) => json("POST", "/api/agent/v1/inventory", a.credential, { scriptVersion: 4, collector: { version: "2.9.0" }, server: { hostname: "PC-HW" }, ...extra });
    let r = await inv({ hardware: { ...hwBlock(), evil: "<script>", cpu: { ...hwBlock().cpu, cores: "6" } } });
    assert.equal(r.status, 200);
    const row = (await db.pool.query(`SELECT data, collected_at FROM rmm_device_hardware WHERE agent_id = $1`, [a.agentId])).rows[0];
    assert.equal(row.data.tpm.version, "2.0");
    assert.equal(row.data.cpu.cores, null, "Text statt Zahl wird null");
    assert.equal(row.data.evil, undefined, "unbekannte Schlüssel fallen weg");
    assert.deepEqual(row.data.nics[0].ipv4, ["10.0.0.9"]);
    assert.ok(row.collected_at);
    const raw = (await db.pool.query(`SELECT payload, schema_version FROM rmm_inventory_uploads WHERE agent_id = $1 ORDER BY id DESC LIMIT 1`, [a.agentId])).rows[0];
    assert.equal(raw.schema_version, 4);
    assert.equal(raw.payload.hardware.evil, undefined, "auch das Rohinventar trägt nur die bereinigte Form");
    assert.equal(raw.payload.hardware.cpu.cores, null);

    // Agent vor 2.9 (kein Block): der gespeicherte Stand bleibt.
    r = await inv({});
    assert.equal(r.status, 200);
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM rmm_device_hardware WHERE agent_id = $1`, [a.agentId])).rows[0].n, 1);

    // Zu groß bzw. kein Objekt: das Inventar kommt an, der Block nicht; der alte Stand bleibt.
    const huge = hwBlock({ os: { storeApps: Array.from({ length: 3000 }, (_, i) => ({ name: `App${"x".repeat(80)}${i}`, version: "1", publisher: "p".repeat(60) })) } });
    r = await inv({ hardware: huge });
    assert.equal(r.status, 200);
    const last = (await db.pool.query(`SELECT payload FROM rmm_inventory_uploads WHERE agent_id = $1 ORDER BY id DESC LIMIT 1`, [a.agentId])).rows[0];
    assert.equal(last.payload.hardware, undefined, "abgelehnter Block nicht im Rohinventar");
    assert.equal((await db.pool.query(`SELECT data FROM rmm_device_hardware WHERE agent_id = $1`, [a.agentId])).rows[0].data.os, null, "alter Stand unverändert");
    r = await inv({ hardware: "kaputt" });
    assert.equal(r.status, 200);
  });

  test("Geräte-Ereignisse: Speicherriegel aus dem Hardware-Block — erster Stand merkt nur, dann je Riegel ein Ereignis", async () => {
    const c = await customer("HW2");
    const a = await enroll(c);
    await db.pool.query(`DELETE FROM rmm_device_events WHERE agent_id = $1`, [a.agentId]);
    const inv = (hardware) => json("POST", "/api/agent/v1/inventory", a.credential, { scriptVersion: 4, server: { hostname: "PC-HW2", deviceType: "PC" }, hardware });
    await inv(hwBlock());
    assert.deepEqual(await devEvents(a.agentId), []);
    await inv(hwBlock({ memory: { totalGb: 24, slots: [...hwBlock().memory.slots, { bankLabel: "DIMM 3", capacityGb: 8, manufacturer: "Kingston", partNumber: "KF432" }] } }));
    const ev = await devEvents(a.agentId);
    assert.deepEqual(ev.map((e) => e.kind), ["hardware.changed"]);
    assert.equal(ev[0].summary, "Hardware geändert: Speicherriegel eingebaut (DIMM 3: 8 GB Kingston KF432)");
    assert.equal(ev[0].detail.field, "ram");
  });
}
