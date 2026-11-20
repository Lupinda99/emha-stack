// Netzwerk-Übersicht und WLANs je Standort, Import-Hilfen
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const QRCode = require("qrcode");
const { encryptField, decryptField, fieldAad, isDecryptFailure } = require("../crypto-fields");
const fieldValidate = require("../lib/field-validate");
const secretRoutes = require("../secret-routes");
const secretHistory = require("../lib/secret-history");
const rateLimit = require("../rate-limit");
const trash = require("../trash");

module.exports = function register(app, deps) {
  const { auditSecretReveal, currentUser, denySecretChange, getPermissions, locationInfo, logAudit,
    maskSecret, pool, safeUrl } = deps;

  // One row per Standort (not a list) — GET creates-on-read with defaults so the frontend never has
  // to special-case "no overview yet", PUT upserts. AAD for the two encrypted fields stays keyed by
  // customer_id (see schema.sql's comment on network_overview), not location_id.
  app.get("/api/locations/:id/network-overview", async (req, res) => {
    const loc = await locationInfo(req.params.id);
    if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
    const { rows } = await pool.query(`SELECT * FROM network_overview WHERE location_id = $1`, [req.params.id]);
    const row = rows[0] || {
      telefonanlage: "", telefonanlage_link: "", mailsystem: "", azure_connect: "", oeffentliche_ip: "", ip_adressbereich: "",
      dhcp_bereich: "", dns: "", gateway: "", domaene: "", domaenen_admin: "", domaenen_admin_passwort: "",
      backup: "", managed_service: "", cloud_bundle: "",
    };
    // Nur „gesetzt ja/nein" — der Wert kommt über POST …/network-overview/reveal (secret-routes.js).
    res.json({ overview: maskSecret(row, "domaenen_admin_passwort") });
  });

  // Netzwerkfelder der Übersicht, die geprüft werden (lib/field-validate.js). DHCP-Bereich bleibt
  // Freitext (parseDhcpRange liest ihn nachsichtig), die übrigen Felder sind Beschreibungen.
  const NETWORK_OVERVIEW_FIELD_KINDS = {
    oeffentliche_ip: ["ipList", "Öffentliche IP"],
    ip_adressbereich: ["cidrList", "IP-Adressbereich"],
    gateway: ["ip", "Gateway"],
    dns: ["hostList", "DNS"],
  };

  const NETWORK_OVERVIEW_FIELDS = [
    "telefonanlage", "telefonanlage_link", "mailsystem", "azure_connect", "oeffentliche_ip", "ip_adressbereich",
    "dhcp_bereich", "dns", "gateway", "domaene", "domaenen_admin", "backup", "managed_service", "cloud_bundle",
  ];

  app.put("/api/locations/:id/network-overview", async (req, res) => {
    const loc = await locationInfo(req.params.id);
    if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
    const body = req.body || {};
    // Teil-Update (Tiefen-Audit A1, Befund 7): ein Feld, das gar nicht mitgeschickt wird, bleibt
    // stehen — dieselbe Regel wie beim PATCH der Datensatztypen. Vorher wurde jedes fehlende Feld zu
    // "" und ein Aufruf ohne `domaenen_admin_passwort` (Assistent, älteres Frontend, eigenes Skript)
    // löschte das Domänen-Admin-Passwort. Wer leeren will, schickt "".
    const curRes = await pool.query(`SELECT * FROM network_overview WHERE location_id = $1`, [req.params.id]);
    const current = curRes.rows[0] || null;
    // Netzwerkfelder prüfen — ein eigener, ablehnender Schritt vor dem Schreiben (Bauregel 16). Ein
    // unverändert zurückgeschickter Altwert bleibt stehen, auch wenn er die Prüfung nicht bestünde.
    const checked = {};
    for (const [f, [kind, label]] of Object.entries(NETWORK_OVERVIEW_FIELD_KINDS)) {
      if (body[f] === undefined) continue;
      const prev = current ? String(current[f] ?? "").trim() : "";
      if (String(body[f] ?? "").trim() === prev) continue;
      const r = fieldValidate.validateField(kind, body[f]);
      if (!r.ok) return res.status(400).json({ error: `${label}: ${r.error}` });
      checked[f] = r.value;
    }
    const vals = NETWORK_OVERVIEW_FIELDS.map((f) => {
      if (body[f] === undefined) return current ? current[f] ?? "" : "";
      if (f in checked) return checked[f];
      return f === "telefonanlage_link" ? safeUrl(body[f]) : String(body[f] || "").trim();
    });
    const aadNo = fieldAad("network_overview", "domaenen_admin_passwort", loc.customer_id);
    const currentPw = current ? current.domaenen_admin_passwort : null;
    if (denySecretChange(req, res, body.domaenen_admin_passwort, currentPw, aadNo)) return;
    // Same "blank means unchanged" rule as the record-type PATCH above — a "doku-no-secrets" user's
    // form starts this field blank (never pre-filled with a value they can't see), so a blank submit
    // here must not silently wipe the real password.
    const keepPw =
      body.domaenen_admin_passwort === undefined ||
      (!getPermissions(req).canViewSecrets && !String(body.domaenen_admin_passwort || "").trim());
    const domainAdminPw = keepPw ? currentPw ?? encryptField("", aadNo) : encryptField(body.domaenen_admin_passwort, aadNo);
    // Upsert und frühere Fassung in einer Transaktion: kein neues Passwort ohne abgelegtes altes.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (!keepPw) {
        await secretHistory.recordChange(client, {
          customerId: loc.customer_id, table: "network_overview", recordId: Number(req.params.id),
          field: "domaenen_admin_passwort", oldEnc: currentPw, newPlain: body.domaenen_admin_passwort, actor: currentUser(req),
        });
      }
      await client.query(
        `INSERT INTO network_overview (location_id, customer_id, ${NETWORK_OVERVIEW_FIELDS.join(", ")}, domaenen_admin_passwort, updated_at)
       VALUES ($1, $2, ${NETWORK_OVERVIEW_FIELDS.map((_, i) => `$${i + 3}`).join(", ")}, $${NETWORK_OVERVIEW_FIELDS.length + 3}, now())
       ON CONFLICT (location_id) DO UPDATE SET
         ${NETWORK_OVERVIEW_FIELDS.map((f, i) => `${f} = $${i + 3}`).join(", ")},
         domaenen_admin_passwort = $${NETWORK_OVERVIEW_FIELDS.length + 3},
         updated_at = now()`,
        [req.params.id, loc.customer_id, ...vals, domainAdminPw]
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await logAudit(pool, {
      customerId: loc.customer_id,
      customerName: loc.customer_name,
      entityType: "network_overview",
      entityName: loc.name,
      action: "updated",
      actor: currentUser(req),
    });
    res.status(204).end();
  });

  // --- WLANs (per Standort) ---
  // Not run through the generic registerRecordType() machinery below — that's hardcoded to
  // customer-scoped routes/AAD, and a location-scoped equivalent for just one table wasn't worth
  // generalizing it for. Same encryption/permission pattern by hand instead.
  app.get("/api/locations/:id/wlans", async (req, res) => {
    const loc = await locationInfo(req.params.id);
    if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
    const { rows } = await pool.query(`SELECT * FROM wlans WHERE location_id = $1 ORDER BY id`, [req.params.id]);
    // Passwort nur als „gesetzt ja/nein"; der Wert kommt über POST /api/wlans/:id/reveal.
    res.json({ items: rows.map((r) => maskSecret(r, "passwort")) });
  });

  app.post("/api/locations/:id/wlans", async (req, res) => {
    const loc = await locationInfo(req.params.id);
    if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
    const ssid = (req.body.ssid || "").trim();
    if (!ssid) return res.status(400).json({ error: "SSID fehlt" });
    if (denySecretChange(req, res, req.body.passwort, null, null)) return;
    const row = await insertWlan(pool, {
      locationId: req.params.id, customerId: loc.customer_id, ssid, passwort: req.body.passwort,
      verschluesselung: req.body.verschluesselung, actor: currentUser(req),
    });
    await logAudit(pool, {
      customerId: loc.customer_id,
      customerName: loc.customer_name,
      entityType: "wlan",
      entityName: `${ssid} (${loc.name})`,
      action: "created",
      actor: currentUser(req),
    });
    res.status(201).json({ item: maskSecret(row, "passwort") });
  });

  // Ein WLAN anlegen — von der Route oben und vom Kunden-Starter (lib/starter-commit.js, dort mit
  // dem Client seiner Transaktion als `db`). Passwort mit der Kunden-AAD wie überall.
  async function insertWlan(db, { locationId, customerId, ssid, passwort, verschluesselung, actor }) {
    const aad = fieldAad("wlans", "passwort", customerId);
    const { rows } = await db.query(
      `INSERT INTO wlans (location_id, ssid, passwort, verschluesselung, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [locationId, ssid, encryptField(passwort, aad), String(verschluesselung || "").trim(), actor]
    );
    return rows[0];
  }

  app.patch("/api/wlans/:id", async (req, res) => {
    const existingRes = await pool.query(`SELECT * FROM wlans WHERE id = $1`, [req.params.id]);
    if (existingRes.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    const existing = existingRes.rows[0];
    const loc = await locationInfo(existing.location_id);
    const ssid = (req.body.ssid || "").trim();
    if (!ssid) return res.status(400).json({ error: "SSID fehlt" });
    const aad = fieldAad("wlans", "passwort", loc.customer_id);
    const secretHidden = !getPermissions(req).canViewSecrets;
    if (denySecretChange(req, res, req.body.passwort, existing.passwort, aad)) return;
    // Nicht mitgeschickt = unverändert (das Formular schickt das Passwort nur, wenn es geändert
    // wurde); leer bei jemandem ohne Passwortrecht ebenso.
    const keepPw = req.body.passwort === undefined || (secretHidden && !String(req.body.passwort || "").trim());
    const passwort = keepPw ? existing.passwort : encryptField(req.body.passwort, aad);
    const verschluesselung = req.body.verschluesselung === undefined ? existing.verschluesselung : String(req.body.verschluesselung || "").trim();
    const client = await pool.connect();
    let rows;
    try {
      await client.query("BEGIN");
      if (!keepPw) {
        await secretHistory.recordChange(client, {
          customerId: loc.customer_id, table: "wlans", recordId: existing.id, field: "passwort",
          oldEnc: existing.passwort, newPlain: req.body.passwort, actor: currentUser(req),
        });
      }
      ({ rows } = await client.query(
        `UPDATE wlans SET ssid = $1, passwort = $2, verschluesselung = $3 WHERE id = $4 RETURNING *`,
        [ssid, passwort, verschluesselung, req.params.id]
      ));
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await logAudit(pool, {
      customerId: loc.customer_id,
      customerName: loc.customer_name,
      entityType: "wlan",
      entityName: `${ssid} (${loc.name})`,
      action: "updated",
      actor: currentUser(req),
    });
    res.json({ item: maskSecret(rows[0], "passwort") });
  });

  app.delete("/api/wlans/:id", async (req, res) => {
    const existingRes = await pool.query(`SELECT * FROM wlans WHERE id = $1`, [req.params.id]);
    if (existingRes.rows.length === 0) return res.status(204).end();
    const existing = existingRes.rows[0];
    const loc = await locationInfo(existing.location_id);
    if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
    // Papierkorb statt endgültig (Tiefen-Audit A1, Befund 4) — das Passwort bleibt Chiffrat.
    await trash.moveToTrashTx(pool, {
      table: "wlans", id: req.params.id, customerId: loc.customer_id, actor: currentUser(req),
      displayName: `${existing.ssid} (${loc.name})`,
    });
    if (loc) {
      await logAudit(pool, {
        customerId: loc.customer_id,
        customerName: loc.customer_name,
        entityType: "wlan",
        entityName: `${existing.ssid} (${loc.name})`,
        action: "deleted",
        actor: currentUser(req),
      });
    }
    res.status(204).end();
  });

  // WIFI: QR format (WIFI:T:<enc>;S:<ssid>;P:<pass>;H:false;;) — every current phone camera scans
  // this directly into "Join network?". Gated by canViewSecrets same as any other password reveal;
  // a "doku-no-secrets" user gets 403 rather than a QR code encoding a placeholder string as if it
  // were the real password.
  function wifiQrPayload(ssid, passwort, verschluesselung) {
    const esc = (s) => String(s || "").replace(/([\\;,:"])/g, "\\$1");
    const enc = /wpa/i.test(verschluesselung) ? "WPA" : /wep/i.test(verschluesselung) ? "WEP" : verschluesselung ? "WPA" : "nopass";
    return `WIFI:T:${enc};S:${esc(ssid)};P:${enc === "nopass" ? "" : esc(passwort)};H:false;;`;
  }

  // Der QR-Code trägt das WLAN-Passwort im Klartext: derselbe Zähler wie der Einzelabruf (Topf
  // "secret-reveal") und no-store für jede Antwort (Sicherheits-Review doku-passwort).
  app.get("/api/wlans/:id/qrcode.svg", rateLimit.perUser(secretRoutes.REVEAL_PER_MINUTE, "secret-reveal", currentUser), async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!getPermissions(req).canViewSecrets) return res.status(403).type("text/plain").send("Forbidden");
    const { rows } = await pool.query(`SELECT * FROM wlans WHERE id = $1`, [req.params.id]);
    if (rows.length === 0) return res.status(404).end();
    const loc = await locationInfo(rows[0].location_id);
    const qrAad = fieldAad("wlans", "passwort", loc ? loc.customer_id : rows[0].location_id);
    const passwort = decryptField(rows[0].passwort, qrAad);
    // Audit 2026-09-23: der QR-Code enthält das WLAN-Passwort im Klartext — er ist ein Reveal wie
    // jeder andere und bekommt denselben Verlaufseintrag (AP-7). Ein nicht entschlüsselbarer Wert
    // wird nicht als Schrott-QR ausgeliefert.
    if (isDecryptFailure(passwort)) return res.status(409).type("text/plain").send("Passwort nicht entschlüsselbar");
    if (rows[0].passwort) auditSecretReveal(req, qrAad);
    const payload = wifiQrPayload(rows[0].ssid, passwort, rows[0].verschluesselung);
    const svg = await QRCode.toString(payload, { type: "svg", margin: 1, width: 220, color: { dark: "#171b20", light: "#ffffff" } });
    res.type("image/svg+xml").send(svg);
  });

  // Shared shape for the flat, customer-scoped record lists (vlans, general_devices, it_users,
  // access_credentials, licenses) — structurally identical (a handful of text columns,
  // exactly one of them encrypted, scoped to a customer, full audit trail), so one parameterized
  // route-registration function instead of five near-duplicate copies. Column names are always our
  // own hardcoded config (never request input) before they ever reach a SQL string; every actual
  // value still goes through parameterized placeholders.
  // Populated by every registerRecordType() call below — reused by the global cross-customer
  // search so its column list can never drift out of sync with the actual CRUD fields.
  const RECORD_TYPE_REGISTRY = [];

  // Normalizes a name for fuzzy comparison — lowercase, alphanumerics only, so "PC-Büro 1",
  // "pc.buero1" and "PC Büro1" all compare equal.
  function normName(v) {
    return String(v || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  }

  function ipv4ToNum(ip) {
    const m = String(ip || "").match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const parts = m.slice(1, 5).map(Number);
    if (parts.some((p) => p > 255)) return null;
    return ((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3];
  }

  // The DHCP-Bereich field on Netzwerk-Übersicht is admin-typed prose (e.g. "10.0.1.80 - 10.0.1.200"),
  // not a strict format — parsed leniently for a plain "ip - ip" shape; anything else (empty field,
  // a CIDR, free text) is treated as "no range configured" so the device-import routes below still
  // work for customers who never filled this field in, rather than raising an error.
  function parseDhcpRange(text) {
    const m = String(text || "").match(/(\d{1,3}(?:\.\d{1,3}){3})\s*-\s*(\d{1,3}(?:\.\d{1,3}){3})/);
    if (!m) return null;
    const start = ipv4ToNum(m[1]);
    const end = ipv4ToNum(m[2]);
    if (start === null || end === null) return null;
    return start <= end ? [start, end] : [end, start];
  }

  function ipInDhcpRange(ip, range) {
    if (!range) return false;
    const n = ipv4ToNum(ip);
    return n !== null && n >= range[0] && n <= range[1];
  }

  // A device sitting in the DHCP range is only worth documenting on import if it's clearly someone's
  // workstation — either the RMM's "last logged-on user" or the device's own name (e.g. "PC-TBOPP")
  // matches a known/about-to-be-created user. Everything else in that range is throwaway noise
  // (guest devices, phones, printers with a dynamic lease) that would just churn every re-import.
  function isLikelyUserDevice(device, knownUsernamesNorm) {
    if (device.lastLogonUser) {
      const ln = normName(device.lastLogonUser);
      if (ln && knownUsernamesNorm.includes(ln)) return true;
    }
    const dn = normName(device.name);
    if (!dn) return false;
    return knownUsernamesNorm.some((un) => un && (dn.includes(un) || un.includes(dn)));
  }

  // Auto-links a user's free-text "Gerät" field to a documented general_devices entry of the same
  // (or near-same) name, whenever the admin hasn't already picked one explicitly via the
  // "Server/Gerät" dropdown — e.g. a user manually typed "PC-Buero1" in Gerät, and a general_devices
  // row named "PC-Buero1" already exists from a network-scan/Windows import. Only auto-links on an
  // exact normalized match, or a single unambiguous substring match — multiple candidates or no
  // match at all leaves linked_general_device_id untouched rather than guessing wrong. Never
  // overrides an already-set link (an explicit dropdown choice always wins).
  async function autoLinkGeneralDevice(customerId, body) {
    if (String(body.linked_general_device_id || "").trim()) return body;
    const geraet = String(body.geraet || "").trim();
    if (!geraet) return body;
    const target = normName(geraet);
    if (!target) return body;
    const { rows } = await pool.query(`SELECT id, name FROM general_devices WHERE customer_id = $1`, [customerId]);
    let match = rows.find((d) => normName(d.name) === target);
    if (!match) {
      const candidates = rows.filter((d) => {
        const dn = normName(d.name);
        return dn && (target.includes(dn) || dn.includes(target));
      });
      if (candidates.length === 1) match = candidates[0];
    }
    return match ? { ...body, linked_general_device_id: String(match.id) } : body;
  }


  return { RECORD_TYPE_REGISTRY, autoLinkGeneralDevice, insertWlan, ipInDhcpRange, isLikelyUserDevice, normName,
    parseDhcpRange };
};
