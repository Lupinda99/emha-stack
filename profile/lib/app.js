// App-Fabrik fuer profile: alles, was eine Anfrage beantwortet, ohne Nebenwirkung beim require
// (kein Pool, kein listen). server.js baut den echten Pool und startet; die Tests uebergeben einen
// gemockten Pool. Gleiches Muster wie sites-admin/lib/app.js.
//
// Re-Audit S4: profile ist „Mein Konto" — die EINE Seite, die bündelt statt dupliziert:
//   - Kontakt (Adresse, Telefon, Mobil) wird jetzt GENUTZT: tickets setzt Telefon/Mobil als
//     Platzhalter in die Mail-Signatur, emergency übernimmt sie in die Anrufliste — beides nur mit
//     der jeweiligen Einwilligung (signatur_freigabe / notfall_freigabe, Standard aus) und nur
//     lesend über /api/internal/* (CUSTOMERS_INTERNAL_SECRET).
//   - Benachrichtigungen: die Vorlieben liegen weiter in settings; profile zeigt und schaltet sie
//     über die interne settings-API (lib/settings-client.js).
//   - Sicherheit: letzte Anmeldung aus Authentik (über settings), Links zu Passwort/MFA/Sitzungen.
//   - Abwesenheit & Vertretung: Zeitraum + Vertreter; tickets zeigt beim Zuweisen einen Hinweis.
const serviceAuth = require("@emha/stack-core/service-auth");
const express = require("express");
const path = require("path");
const QRCode = require("qrcode");
const { createSettingsClient } = require("./settings-client");

const MAX_FIELD_LEN = 200;
const PROFILE_FIELDS = ["strasse", "plz", "ort", "telefon", "mobil"];
const CONSENT_FIELDS = { signaturFreigabe: "signatur_freigabe", notfallFreigabe: "notfall_freigabe" };
const MAX_ABSENCE_DAYS = 366;
const USERNAME_RE = /^[A-Za-z0-9._@+-]{1,150}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// A7-Audit (profile/lib/app.js:28-40): bislang wurde nur Typ und Länge geprüft — eine kaputte PLZ
// oder Telefonnummer landete ungeprüft im vCard-QR. Nur für die Felder mit einem klaren, engen
// Format gibt es ein Muster; Straße/Ort bleiben bewusst frei (zu viele gültige Schreibweisen).
// Review-Nachbesserung: 5 Ziffern hätte Kolleg:innen mit österreichischer/schweizer PLZ (4-stellig)
// ausgeschlossen -- 4-5 Ziffern deckt DE/AT/CH ab, ohne ein eigenes Länderfeld einzuführen.
// Telefon auf 30 statt 20 Zeichen angehoben (Durchwahl-Schreibweisen wie "+49 731 123456-4567").
const PHONE_RE = /^\+?[\d\s()/-]{6,30}$/;
const FIELD_PATTERNS = {
  plz: /^\d{4,5}$/,
  // Grosszuegig genug fuer +49/0-Schreibweisen, Durchwahlen und Trenner, aber lehnt Buchstaben-
  // Muell und Ein-Zeichen-Eingaben ab.
  telefon: PHONE_RE,
  mobil: PHONE_RE,
};
const FIELD_PATTERN_HINTS = {
  plz: "PLZ muss aus 4-5 Ziffern bestehen.",
  telefon: "Telefonnummer sieht ungültig aus (nur Ziffern, Leerzeichen und + ( ) / - erlaubt, max. 30 Zeichen).",
  mobil: "Mobilnummer sieht ungültig aus (nur Ziffern, Leerzeichen und + ( ) / - erlaubt, max. 30 Zeichen).",
};

// Authentik sends UTF-8 header values, but Node's http parser decodes headers as latin1 —
// re-decode to fix mangled umlauts etc. in names.
function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

// The row key is ALWAYS derived from this trusted, Caddy-set header — never from a client-
// supplied id/param anywhere in this file. That makes reading/editing another user's profile
// structurally impossible, not just checked: there is no code path that accepts a target user.
// (Die internen Lesepfade /api/internal/* nennen einen Nutzer — sie sind nicht über Caddy
// erreichbar, nur mit CUSTOMERS_INTERNAL_SECRET, und liefern nur, was der Nutzer freigegeben hat.)
function currentUsername(req) {
  return headerUtf8(req, "X-Authentik-Username");
}

function isValidDate(v) {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// Validierung als eigener, ablehnender Schritt (Bauregel 16): ein zu langes, nicht-textliches oder
// (bei plz/telefon/mobil) falsch formatiertes Feld wird mit 400 zurueckgewiesen, nicht
// stillschweigend gekuerzt oder unformatiert durchgelassen. Fehlende Felder gelten als leer bzw.
// "aus" und bleiben optional — die Angaben sind freiwillig (siehe Hinweistext im Formular).
//
// `currentValues` (Review-Nachbesserung): der schon gespeicherte Stand, falls vorhanden. Ein Wert,
// der unveraendert aus der DB zurueckkommt (der Nutzer hat z. B. nur die Strasse geaendert),
// blockiert das Speichern NICHT, selbst wenn er nach dem neuen, strengeren Muster ungueltig waere
// -- sonst kaeme niemand mit einer alten, vor dieser Pruefung gespeicherten Nummer mehr an sein
// Profil heran, ohne sie zwangsweise zu aendern. Nur ein NEU eingegebener, ungueltiger Wert wird
// abgelehnt.
//
// `self`: eigener Benutzername — man kann sich nicht selbst vertreten.
function validateProfileBody(body, currentValues = {}, { self = "" } = {}) {
  const src = body && typeof body === "object" ? body : {};
  const values = {};
  for (const field of PROFILE_FIELDS) {
    const raw = src[field] == null ? "" : src[field];
    if (typeof raw !== "string") return { error: `Feld ${field} muss Text sein.` };
    const value = raw.trim();
    if (value.length > MAX_FIELD_LEN) return { error: `Feld ${field} darf höchstens ${MAX_FIELD_LEN} Zeichen haben.` };
    const pattern = FIELD_PATTERNS[field];
    const unchanged = currentValues[field] !== undefined && currentValues[field] !== null && value === currentValues[field];
    if (value && pattern && !unchanged && !pattern.test(value)) return { error: FIELD_PATTERN_HINTS[field] };
    values[field] = value;
  }
  for (const key of Object.keys(CONSENT_FIELDS)) {
    const raw = src[key] == null ? false : src[key];
    if (typeof raw !== "boolean") return { error: `Feld ${key} muss ja/nein sein.` };
    values[key] = raw;
  }
  const von = src.abwesendVon == null ? "" : src.abwesendVon;
  const bis = src.abwesendBis == null ? "" : src.abwesendBis;
  const vertreter = src.vertreter == null ? "" : src.vertreter;
  if (typeof von !== "string" || typeof bis !== "string" || typeof vertreter !== "string") return { error: "Abwesenheit: ungültige Angaben." };
  if ((von && !bis) || (!von && bis)) return { error: "Abwesenheit: bitte Beginn und Ende angeben (oder beide leer lassen)." };
  if (von && (!isValidDate(von) || !isValidDate(bis))) return { error: "Abwesenheit: Datum im Format JJJJ-MM-TT angeben." };
  if (von && von > bis) return { error: "Abwesenheit: das Ende liegt vor dem Beginn." };
  if (von && (Date.parse(bis) - Date.parse(von)) / 86400e3 > MAX_ABSENCE_DAYS) return { error: `Abwesenheit: höchstens ${MAX_ABSENCE_DAYS} Tage am Stück.` };
  const v = vertreter.trim();
  if (v && !USERNAME_RE.test(v)) return { error: "Vertretung: ungültiger Benutzername." };
  if (v && self && v === self) return { error: "Vertretung: du kannst dich nicht selbst vertreten." };
  if (v && !von) return { error: "Vertretung: bitte auch den Zeitraum der Abwesenheit angeben." };
  values.abwesendVon = von || null;
  values.abwesendBis = bis || null;
  values.vertreter = v;
  return { values };
}

// vCard 3.0, minimal fields — same escaping/format as labels.emha.app's vCard label type
// (duplicated rather than cross-service-called, matching this stack's per-app-independence
// philosophy — see go.emha.app's own duplicated MAC-vendor lookup for the same reasoning).
function escapeVcardField(v) {
  // Zeilenumbrüche als \n (RFC 2426 5.8.4): roh würde ein Umbruch im Namen oder in der Telefonnummer
  // eine eigene vCard-Zeile beginnen (z. B. eine fremde URL: oder EMAIL: in den QR-Code schmuggeln).
  return String(v || "")
    .replace(/([\\;,])/g, "\\$1")
    .replace(/\r\n|\r|\n/g, "\\n");
}
function buildVcardQrContent({ name, phone, mobile, email }) {
  const lines = ["BEGIN:VCARD", "VERSION:3.0", `N:;${escapeVcardField(name)};;;`, `FN:${escapeVcardField(name)}`];
  if (phone) lines.push(`TEL:${escapeVcardField(phone)}`);
  if (mobile) lines.push(`TEL;TYPE=CELL:${escapeVcardField(mobile)}`);
  if (email) lines.push(`EMAIL:${escapeVcardField(email)}`);
  lines.push("END:VCARD");
  return lines.join("\n");
}

const SELECT_OWN = `SELECT strasse, plz, ort, telefon, mobil, signatur_freigabe, notfall_freigabe,
       to_char(abwesend_von, 'YYYY-MM-DD') AS abwesend_von, to_char(abwesend_bis, 'YYYY-MM-DD') AS abwesend_bis,
       vertreter, anzeige_name, email FROM user_profiles WHERE authentik_username = $1`;
const EMPTY_ROW = { strasse: "", plz: "", ort: "", telefon: "", mobil: "", signatur_freigabe: false, notfall_freigabe: false, abwesend_von: null, abwesend_bis: null, vertreter: "", anzeige_name: "", email: "" };

// Wer welchen internen Lesepfad aufruft (Kanten-Tabelle, Inventar 2026-10-01); Pfad relativ zu /api/internal.
const INTERNAL_CALLERS = [
  [/^\/profiles\/[^/]+\/?$/, ["tickets"]],
  [/^\/absences\/?$/, ["tickets"]],
  [/^\/staff-contacts\/?$/, ["emergency"]],
];
const internalCallersFor = (p) => (INTERNAL_CALLERS.find(([re]) => re.test(p)) || [null, undefined])[1];

function createApp({ pool, internalSecret = process.env.INTERNAL_SECRET || "", customersSecret = process.env.CUSTOMERS_INTERNAL_SECRET || "", settings, publicDir } = {}) {
  if (!pool) throw new Error("createApp: pool fehlt");
  // Tiefe-Audit T2, Befund 6 ("Secrets paarweise verschieden"): internalSecret (Caddy, App-Gate)
  // und customersSecret (Kundenstamm, /api/internal/*) sichern zwei verschiedene Vertrauensstufen.
  // Wären sie gleich, käme JEDER Aufrufer mit dem einen Geheimnis auch durch die andere Sperre --
  // das app-eigene Caddy-Secret würde plötzlich auch die internen Lesepfade öffnen. Laut beim
  // Start scheitern statt eine stillschweigend zu schwache Absicherung zu betreiben.
  if (internalSecret && customersSecret && internalSecret === customersSecret) {
    throw new Error("PROFILE_INTERNAL_SECRET und CUSTOMERS_INTERNAL_SECRET dürfen nicht gleich sein.");
  }
  const settingsClient = settings || createSettingsClient();
  const app = express();

  // Express 4's router does not catch a promise rejected inside an async handler — left alone, such a
  // request just hangs forever with no response ever sent, and the process-wide unhandledRejection net
  // in server.js only keeps the *process* alive, it does nothing for the *request*. Wrapping the route
  // methods here, once and before any route is registered, forwards every async rejection to the
  // central error middleware at the bottom of this file instead (same pattern as doku).
  ["get", "post", "put", "patch", "delete"].forEach((method) => {
    const original = app[method].bind(app);
    app[method] = (routePath, ...handlers) => {
      const wrapped = handlers.map((h) =>
        typeof h === "function" && h.length < 4
          ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)
          : h
      );
      return original(routePath, ...wrapped);
    };
  });

  // Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
  // localhost, never reachable from outside it) — registered before the internal-secret gate so
  // it does not need X-Internal-Auth. Reveals nothing but process liveness.
  app.get("/healthz", (req, res) => res.status(200).send("ok"));
  // Bereitschaft getrennt von Lebendigkeit (Masterplan Kap. 158): ohne Datenbank kein Verkehr.
  app.get("/readyz", async (req, res) => {
    try {
      await Promise.race([pool.query("SELECT 1"), new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 2000))]);
      res.status(200).send("ready");
    } catch {
      res.status(503).send("db");
    }
  });

  // --- Interne Lesepfade für andere Apps (Re-Audit S4) --------------------------------------------
  // Nur im Docker-Netz, nur mit CUSTOMERS_INTERNAL_SECRET (dasselbe Muster wie die Console-Routen
  // der anderen Apps), immer 404 statt 403 bei falschem Geheimnis. Registriert VOR der App-Sperre,
  // weil die Aufrufer (tickets, emergency) das app-eigene INTERNAL_SECRET nicht kennen. Nur lesend,
  // und nur, was der Nutzer ausdrücklich freigegeben hat.
  // Seit Paket service-auth: Dienst-Token mit Absender je Pfad, CUSTOMERS_INTERNAL_SECRET nur Übergang.
  app.use("/api/internal", (req, res, next) => {
    if (!serviceAuth.authenticateService(req, { app: "profile", allow: internalCallersFor(req.path), legacy: customersSecret }).ok) return res.status(404).end();
    res.set("Cache-Control", "no-store");
    next();
  });

  // tickets: Telefon/Mobil für die Platzhalter der Mail-Signatur — nur mit signatur_freigabe.
  app.get("/api/internal/profiles/:username", async (req, res) => {
    const username = String(req.params.username || "");
    if (!USERNAME_RE.test(username)) return res.status(400).json({ error: "Ungültiger Benutzername." });
    const { rows } = await pool.query("SELECT telefon, mobil, signatur_freigabe FROM user_profiles WHERE authentik_username = $1", [username]);
    const row = rows[0];
    const ok = !!(row && row.signatur_freigabe);
    res.json({ username, telefon: ok ? row.telefon || "" : "", mobil: ok ? row.mobil || "" : "", freigegeben: ok });
  });

  // Aktive Benutzernamen aus Authentik (über settings, wie /api/colleagues) -- oder `null`, wenn
  // settings gerade nicht antwortet. T-P1 (Tiefe-Audit T2, Befund 5): Ausgeschiedene (in Authentik
  // deaktiviert) sollen nie als Notfallkontakt oder Vertretung erscheinen, auch wenn ihre
  // profile-Zeile (noch) nicht durch das Offboarding geleert wurde (lib/directory-sync.js). Bei
  // Unerreichbarkeit fällt diese Liste auf LEER zurück (wie /api/colleagues) -- private
  // Kontaktdaten lieber kurz gar nicht zeigen als riskieren, eine ausgeschiedene Person zu zeigen.
  async function activeUsernames() {
    const r = await settingsClient.users();
    if (!r.ok || !r.data || !Array.isArray(r.data.users)) return null;
    return new Set(r.data.users.filter((u) => u && u.active && u.username).map((u) => u.username));
  }

  // emergency: Kolleg:innen, die ihre Nummern für Notfallhandbücher freigegeben haben.
  app.get("/api/internal/staff-contacts", async (req, res) => {
    const active = await activeUsernames();
    if (!active) return res.json({ contacts: [] });
    const { rows } = await pool.query(
      `SELECT authentik_username, anzeige_name, email, telefon, mobil FROM user_profiles
        WHERE notfall_freigabe AND (telefon <> '' OR mobil <> '') ORDER BY anzeige_name, authentik_username`
    );
    res.json({
      contacts: rows
        .filter((r) => active.has(r.authentik_username))
        .map((r) => ({ username: r.authentik_username, name: r.anzeige_name || r.authentik_username, email: r.email || "", telefon: r.telefon || "", mobil: r.mobil || "" })),
    });
  });

  // tickets: laufende und kommende Abwesenheiten (Ende heute oder später).
  app.get("/api/internal/absences", async (req, res) => {
    const active = await activeUsernames();
    if (!active) return res.json({ absences: [] });
    const { rows } = await pool.query(
      `SELECT p.authentik_username, p.anzeige_name, to_char(p.abwesend_von, 'YYYY-MM-DD') AS abwesend_von,
              to_char(p.abwesend_bis, 'YYYY-MM-DD') AS abwesend_bis, p.vertreter, v.anzeige_name AS vertreter_name
         FROM user_profiles p LEFT JOIN user_profiles v ON v.authentik_username = p.vertreter
        WHERE p.abwesend_bis IS NOT NULL AND p.abwesend_bis >= CURRENT_DATE ORDER BY p.abwesend_von`
    );
    res.json({
      absences: rows
        // Eine ausgeschiedene abwesende Person hat hier nichts mehr zu suchen (T-P1).
        .filter((r) => active.has(r.authentik_username))
        .map((r) => {
          // Ein ausgeschiedener Vertreter ist ebenfalls kein gültiges Ziel mehr -- lieber "keine
          // Vertretung angegeben" zeigen als auf ein deaktiviertes Konto verweisen.
          const vertreterActive = r.vertreter && active.has(r.vertreter);
          return {
            username: r.authentik_username,
            name: r.anzeige_name || r.authentik_username,
            von: r.abwesend_von,
            bis: r.abwesend_bis,
            vertreter: vertreterActive ? r.vertreter : null,
            vertreterName: vertreterActive ? r.vertreter_name || r.vertreter : null,
          };
        }),
    });
  });

  // --- Interne Aufruf-Sperre ---
  // Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
  // nach bestandener forward_auth-Pruefung setzt. Alles im Netz `edge` (Caddy und alle Apps) kann diesen Container aber
  // direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
  // jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
  // App-Sperre (Caddy → profile): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
  app.use((req, res, next) => {
    if (!serviceAuth.hasLegacySecret(req, internalSecret)) {
      return res.status(403).type("text/plain").send("Forbidden");
    }
    next();
  });
  app.set("trust proxy", true);
  app.use(express.json({ limit: "16kb" }));
  // HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
  app.use(express.static(publicDir || path.join(__dirname, "..", "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));

  // Consumed by the shared account-menu.js widget (avatar initial, name/email in the dropdown,
  // admin-link visibility) — every other backend-having app already has this route; profile was
  // missing it, which is why its header avatar was stuck on the generic placeholder icon instead of
  // showing an initial letter like everywhere else (render() in account-menu.js never ran because
  // its fetch("/api/me") 404'd and the failure is caught-and-ignored by design).
  app.get("/api/me", (req, res) => {
    const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
    res.json({
      user: currentUsername(req),
      name: headerUtf8(req, "X-Authentik-Name"),
      email: headerUtf8(req, "X-Authentik-Email"),
      isAdmin: groups.includes("admins"),
    });
  });

  function requireUser(req, res) {
    const username = currentUsername(req);
    if (!username) {
      res.status(401).json({ error: "Nicht angemeldet" });
      return null;
    }
    return username;
  }

  app.get("/api/profile", async (req, res) => {
    const username = requireUser(req, res);
    if (!username) return;
    const name = headerUtf8(req, "X-Authentik-Name");
    const email = headerUtf8(req, "X-Authentik-Email");
    const { rows } = await pool.query(SELECT_OWN, [username]);
    const row = { ...EMPTY_ROW, ...(rows[0] || {}) };
    // Befund 7 (Tiefe-Audit T2, "GET schreibt"): dieses Nachführen von anzeige_name/email aus
    // Authentik lief bis hierher bei JEDEM Aufruf von GET /api/profile -- ein lesender Endpunkt,
    // der nebenbei schreibt, gehört nicht in eine best-effort-Verzweigung eines GETs (Bauregel 16
    // sinngemäß). Es passiert jetzt in PUT /api/profile (jede Speicherung führt den aktuellen
    // Namen/E-Mail mit) UND regelmäßig im Hintergrund für alle Profile, siehe
    // lib/directory-sync.js/server.js -- nicht mehr hier.
    res.json({
      name,
      email,
      strasse: row.strasse,
      plz: row.plz,
      ort: row.ort,
      telefon: row.telefon,
      mobil: row.mobil,
      signaturFreigabe: !!row.signatur_freigabe,
      notfallFreigabe: !!row.notfall_freigabe,
      abwesendVon: row.abwesend_von || null,
      abwesendBis: row.abwesend_bis || null,
      vertreter: row.vertreter || "",
    });
  });

  app.put("/api/profile", async (req, res) => {
    const username = requireUser(req, res);
    if (!username) return;
    // Review-Nachbesserung: der schon gespeicherte Stand geht in die Validierung, damit ein
    // unveraendertes Altfeld (z. B. eine vor der Format-Pruefung gespeicherte PLZ) das Speichern
    // anderer Felder nicht blockiert -- siehe validateProfileBody().
    const { rows: currentRows } = await pool.query(SELECT_OWN, [username]);
    const { error, values } = validateProfileBody(req.body, currentRows[0] || {}, { self: username });
    if (error) return res.status(400).json({ error });
    await pool.query(
      `INSERT INTO user_profiles (authentik_username, strasse, plz, ort, telefon, mobil, signatur_freigabe, notfall_freigabe,
                                  abwesend_von, abwesend_bis, vertreter, anzeige_name, email, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now())
       ON CONFLICT (authentik_username)
       DO UPDATE SET strasse = $2, plz = $3, ort = $4, telefon = $5, mobil = $6, signatur_freigabe = $7, notfall_freigabe = $8,
                     abwesend_von = $9, abwesend_bis = $10, vertreter = $11, anzeige_name = $12, email = $13, updated_at = now()`,
      [
        username, values.strasse, values.plz, values.ort, values.telefon, values.mobil,
        values.signaturFreigabe, values.notfallFreigabe, values.abwesendVon, values.abwesendBis, values.vertreter,
        headerUtf8(req, "X-Authentik-Name"), headerUtf8(req, "X-Authentik-Email"),
      ]
    );
    res.json({ ok: true });
  });

  // --- Benachrichtigungen (settings) ----------------------------------------------------------
  function settingsUnavailable(res, r) {
    const text = r.reason === "nicht-verbunden"
      ? "Die Einstellungen sind mit dieser Seite nicht verbunden — Benachrichtigungen bitte in den Einstellungen ändern."
      : "Die Einstellungen sind gerade nicht erreichbar — bitte später erneut versuchen.";
    return res.status(503).json({ error: text, reason: r.reason || "fehler" });
  }

  app.get("/api/notifications", async (req, res) => {
    const username = requireUser(req, res);
    if (!username) return;
    const r = await settingsClient.notifications(username);
    if (!r.ok) return r.status && r.status < 500 ? res.status(r.status).json(r.data || {}) : settingsUnavailable(res, r);
    res.json({ ...r.data, email: headerUtf8(req, "X-Authentik-Email") });
  });

  // Eigener, ablehnender Schritt vor der Weitergabe: nur ein flaches Objekt aus Ereignisschlüsseln
  // mit true/false/null — was genau erlaubt ist, prüft settings noch einmal (validatePrefChanges).
  app.put("/api/notifications", async (req, res) => {
    const username = requireUser(req, res);
    if (!username) return;
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) return res.status(400).json({ error: "Ungültige Anfrage." });
    const entries = Object.entries(body);
    if (!entries.length || entries.length > 60) return res.status(400).json({ error: "Ungültige Anfrage." });
    for (const [k, v] of entries) {
      if (!/^(inapp:)?[a-z_]+\.[a-z_.]+$/.test(k) || !(v === true || v === false || v === null)) return res.status(400).json({ error: "Ungültige Anfrage." });
    }
    const r = await settingsClient.setNotifications(username, body);
    if (!r.ok) return r.status && r.status < 500 ? res.status(r.status).json(r.data || {}) : settingsUnavailable(res, r);
    res.json(r.data);
  });

  // --- Sicherheit ----------------------------------------------------------------------------
  // Letzte Anmeldung aus Authentik (über settings). MFA-Stand ist mit den Rechten des settings-
  // Dienstkontos nicht lesbar — `mfa: null`, die Oberfläche zeigt dann nur die Links zu Authentik.
  app.get("/api/security", async (req, res) => {
    const username = requireUser(req, res);
    if (!username) return;
    const r = await settingsClient.security(username);
    if (!r.ok || !r.data) return res.json({ available: false, lastLogin: null, mfa: null });
    res.json({ available: true, lastLogin: r.data.lastLogin || null, active: r.data.active !== false, mfa: r.data.mfa ?? null });
  });

  // Auswahl für die Vertretung: aktive Kolleg:innen aus Authentik (über settings), ohne einen selbst.
  app.get("/api/colleagues", async (req, res) => {
    const username = requireUser(req, res);
    if (!username) return;
    const r = await settingsClient.users();
    if (!r.ok || !r.data || !Array.isArray(r.data.users)) return res.json({ available: false, users: [] });
    const users = r.data.users
      .filter((u) => u && u.active && u.username && u.username !== username)
      .map((u) => ({ username: u.username, name: u.name || u.username }))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
    res.json({ available: true, users });
  });

  app.get("/api/vcard-qr", async (req, res) => {
    const username = requireUser(req, res);
    if (!username) return;
    const name = headerUtf8(req, "X-Authentik-Name");
    const email = headerUtf8(req, "X-Authentik-Email");
    if (!name) return res.status(400).json({ error: "Kein Name im Konto hinterlegt" });
    const { rows } = await pool.query("SELECT telefon, mobil FROM user_profiles WHERE authentik_username = $1", [username]);
    const phone = rows[0] ? rows[0].telefon : "";
    const mobile = rows[0] ? rows[0].mobil || "" : "";
    const vcard = buildVcardQrContent({ name, phone, mobile, email });
    const qr = await QRCode.toDataURL(vcard, { margin: 1, width: 200 });
    res.json({ name, email, phone, mobile, qr, vcard });
  });

  // Freundliche 404-Seite im App-Layout für unbekannte Adressen im Browser (GET, Accept text/html);
  // alles andere (API, Fetch, curl) bekommt weiter JSON.
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api") || req.accepts(["json", "html"]) !== "html") {
      return res.status(404).json({ error: "Nicht gefunden" });
    }
    res.status(404).set("Cache-Control", "no-cache").sendFile(path.join(publicDir || path.join(__dirname, "..", "public"), "404.html"));
  });

  // Central error handler (4-arg signature, registered last as Express requires). It never returns
  // err.message: anything arriving here is by definition an error no route turned into its own clear
  // message, so it carries internal detail (stack fragments, paths, library internals) that must not
  // reach a client.
  app.use((err, req, res, next) => {
    console.error("Unhandled route error:", err);
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    const message = status === 500 ? "Ein interner Fehler ist aufgetreten." : "Ungültige Anfrage.";
    if (req.path.startsWith("/api") || (req.get("accept") || "").includes("application/json")) {
      return res.status(status).json({ error: message });
    }
    res.status(status).type("text/plain").send(message);
  });

  return app;
}

module.exports = { createApp, headerUtf8, validateProfileBody, escapeVcardField, buildVcardQrContent, MAX_FIELD_LEN, PROFILE_FIELDS };
