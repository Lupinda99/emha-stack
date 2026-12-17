// RMM: Installationsskript, MSI und Paket je Standort
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const fs = require("fs");
const { encryptField, decryptField, fieldAad } = require("../crypto-fields");
const agentApi = require("./agent-api");
const archiver = require("archiver");
const { appName } = require("@emha/stack-core/app-names");

module.exports = function register(app, deps) {
  const { agentFileInfo, currentUser, hasPermission, logAudit, pool, publicBaseUrl, requirePermission } = deps;

  // --- Installationsskript pro Kunde und Standort ----------------------------------------------
  //
  // Der Token allein hilft niemandem: man muss ihn abtippen oder kopieren, an die richtige Stelle
  // einer Befehlszeile setzen und die MSI separat besorgen. Das Skript hier macht daraus eine
  // Datei, die man auf den Zielrechner legt und als Administrator startet — Token ist drin,
  // Installationspaket holt es sich selbst.

  // Wie das Skript an die MSI kommt: über denselben Token. Er berechtigt ohnehin dazu, ein Gerät zu
  // registrieren; ihm zusätzlich das Herunterladen des Installationspakets zu erlauben, gibt nichts
  // preis, was er nicht schon könnte — und die Alternative wäre, den Download offen ins Netz zu
  // stellen oder den Techniker die Datei von Hand mitschleppen zu lassen.
  app.get("/api/agent/v1/installer/:kind", async (req, res) => {
    const header = req.get("authorization") || "";
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    if (!match) return res.status(401).type("text/plain").send("Token fehlt.");

    const { rows } = await pool.query(
      `SELECT id, enabled, expires_at, revoked_at FROM rmm_enrollment_profiles WHERE token_hash = $1`,
      [agentApi.sha256(match[1])]
    );
    const profile = rows[0];
    const dead = !profile || !profile.enabled || profile.revoked_at
      || (profile.expires_at && new Date(profile.expires_at) < new Date());
    if (dead) return res.status(401).type("text/plain").send("Token ungültig, abgelaufen oder widerrufen.");

    // Bewusst NICHT use_count hochzählen: das Herunterladen ist keine Installation. Sonst wäre eine
    // Obergrenze von 5 nach fünf Downloadversuchen aufgebraucht, ohne dass ein Gerät dazugekommen ist.
    const info = agentFileInfo(req.params.kind);
    if (!info) return res.status(404).type("text/plain").send("Diese Datei steht derzeit nicht bereit.");
    res.type(info.type);
    res.download(info.full, info.file);
  });

  // Das Skript selbst. Braucht eine angemeldete Sitzung — es enthält den Token im Klartext.
  // Ein Paket pro Standort: Installationsdatei UND Skript in einem ZIP. Einmal auf eine Freigabe
  // legen, alle Rechner des Standorts installieren von dort. Das Skript darin erkennt die Datei
  // neben sich und laedt nichts mehr nach.
  //
  // Genau dafuer gibt es das: ohne Paket zieht jeder einzelne Rechner dieselben 12 MB ueber die
  // Internetleitung des Kunden — bei vierzig Arbeitsplaetzen vierzigmal dieselbe Datei.
  // --- Installationsdatei je Standort ----------------------------------------------------------
  //
  // Der Weg, den ein Techniker tatsächlich geht: Standort aufmachen, eine Datei herunterladen,
  // auf dem Rechner doppelklicken. Der Enrollment-Token ist dabei kein Thema, das jemand verwaltet
  // — er wird beim ersten Download für diesen Standort angelegt und danach wiederverwendet.
  //
  // Vorher gab es hier zwei Knöpfe mit der Aufschrift "MSI": einen für die rohe Datei ohne Token
  // und einen beim Token. Wer den falschen erwischte, installierte etwas, das sich nie melden
  // konnte — und merkte es erst, wenn nichts ankam. Die rohe Datei ist deshalb aus der Oberfläche
  // verschwunden.

  // Seit 2026-09-28 (Agent 2.7.3): die MSI bleibt byteidentisch (signierbar, AP-1), der Token
  // reist im DATEINAMEN mit („…_emha_<43 Zeichen>.msi"). Das Paket reicht seinen eigenen Pfad an
  // die Einrichtung weiter, die den Token dort herausliest — Doppelklick genügt, kein Skript. Vorher
  // wurde ein Platzhalter in den Bytes ersetzt; seit dessen Entfernung (AP-1) lieferte dieser Knopf
  // nur noch einen Fehler 500. Der Token ist 30 Tage gültig und neue Agenten warten auf Freigabe.
  function sendMsiWithToken(res, { customerName, locationName, token }) {
    const msi = agentFileInfo("msi");
    if (!msi) return res.status(503).json({ error: "Das Installationspaket steht auf dem Server gerade nicht bereit." });
    const base = `Agent-${slugForFile(customerName)}${locationName ? "-" + slugForFile(locationName) : ""}`;
    res.setHeader("Content-Type", "application/x-msi");
    res.setHeader("Content-Disposition", `attachment; filename="${base}_${token}.msi"`);
    res.setHeader("Content-Length", String(msi.size));
    fs.createReadStream(msi.full).pipe(res);
  }

  // Holt den gültigen Token dieses Standorts oder legt einen an. Genau ein aktiver Token je
  // Standort: mehrere brächten nichts und machten die Widerrufsliste unübersichtlich.
  // Ablauf für beiläufig angelegte Zugänge (Befund 3). Ein Standort-Token wird beim Download
  // erzeugt und danach jahrelang weiterverwendet; ohne Ablauf bleibt es unbefristet gültig, und ein
  // einmal aus einem Installationspaket abgeflossener Token bleibt es ebenso. 30 Tage reichen für
  // jeden realen Rollout — läuft er länger, legt der nächste Download automatisch einen neuen an.
  // Dieselbe Vorgabe wie das Formular (lib/enrollment-expiry.js, Paket H1).
  const AUTO_TOKEN_DAYS = require("../lib/enrollment-expiry").DEFAULT_DAYS;

  // Ein Profil taugt nur, wenn sein Token die Form hat, die agent-api beim Registrieren annimmt.
  // Der Demo-Seed legte bis 2026-09-28 Tokens ohne "emha_" an; das neueste Profil eines Standorts
  // wanderte so ins Installationspaket, und jedes damit installierte Gerät wurde still abgewiesen.
  // Solche Profile werden übergangen — gibt es kein anderes, stellt der Aufrufer einen neuen aus.
  const STALE_TOKEN_ERROR = "Dieser Token hat ein veraltetes Format und würde bei der Registrierung abgewiesen — bitte einen neuen ausstellen.";

  const { packageAvailability: packageAvailabilityOf } = require("./package-availability");
  const packageAvailability = (row) => packageAvailabilityOf(row, {
    decrypt: (r) => decryptField(r.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", r.customer_id)),
    isEnrollmentToken: (t) => agentApi.isEnrollmentToken(t),
  });

  function firstUsableProfile(rows) {
    for (const row of rows) {
      const token = decryptField(row.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", row.customer_id));
      if (agentApi.isEnrollmentToken(token)) return { row, token };
    }
    return null;
  }

  async function tokenForLocation(customerId, locationId, actor, mayManage) {
    // Befund 2: die Rechteprüfung stand früher NACH dem Frühausstieg für bereits vorhandene
    // Profile — sie griff also nur beim allerersten Aufruf je Standort und danach nie wieder.
    // Sie gehört vor beide Zweige: einen bestehenden Token auszulesen ist genauso eine
    // Rechtevergabe wie einen neuen auszustellen.
    //
    // Geprüft wird das Recht rmm.enrollment.manage und nicht mehr die Gruppe "admins" allein:
    // sonst käme ein rmm-admin, der über alle Geschwisterrouten Token ausstellen und widerrufen
    // darf, ausgerechnet hier nicht durch.
    if (!mayManage) {
      const err = new Error("Für Agent-Zugänge fehlt das Recht.");
      err.status = 403;
      throw err;
    }
    const { rows } = await pool.query(
      `SELECT * FROM rmm_enrollment_profiles
      WHERE customer_id = $1
        AND location_id IS NOT DISTINCT FROM $2
        AND enabled AND revoked_at IS NULL
        AND expires_at > now()
        AND token_enc <> ''
      ORDER BY created_at DESC`,
      [customerId, locationId]
    );
    const usable = firstUsableProfile(rows);
    if (usable) return usable.token;

    const token = agentApi.newToken();
    const name = locationId ? "Standort" : "Kundenweit";
    // max_uses bleibt offen: wie viele Rechner an einem Standort stehen, weiß der Server nicht, und
    // eine geratene Obergrenze würde mitten in einem Rollout stillschweigend das nächste Gerät
    // abweisen — ein Fehler, der wie ein Netzwerkproblem aussieht. Die Begrenzung übernimmt hier
    // der Ablauf; wer eine Zählgrenze braucht, stellt den Token über das Formular aus.
    const expiresAt = new Date(Date.now() + AUTO_TOKEN_DAYS * 86400000);
    // P0-5: auch dieser automatisch angelegte Zugang lässt neue Agenten auf Freigabe warten
    // (umschaltbar in der Agentenliste des Kunden). Bestehende Zugänge behalten ihre Einstellung.
    await pool.query(
      `INSERT INTO rmm_enrollment_profiles
       (customer_id, location_id, name, token_hash, token_enc, expires_at, created_by, auto_approve)
     VALUES ($1,$2,$3,$4,$5,$6,$7,false)`,
      [
        customerId, locationId, name,
        agentApi.sha256(token),
        encryptField(token, fieldAad("rmm_enrollment_profiles", "token_enc", customerId)),
        expiresAt, actor,
      ]
    );
    await logAudit(pool, {
      customerId,
      entityType: "rmm_enrollment_profiles",
      entityName: name,
      action: "created",
      detail: `Enrollment-Token beim Download angelegt, gültig bis ${expiresAt.toISOString().slice(0, 10)}`,
      actor,
    });
    return token;
  }

  async function serveAgentMsi(req, res, { customerId, locationId }) {
    // Befund 1: diese Datei trägt den Token im Klartext in sich. Sie auszuliefern ist dieselbe
    // Handlung wie den Token auszustellen — also dasselbe Recht.
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
    const custRes = await pool.query(`SELECT name FROM customers WHERE id = $1`, [customerId]);
    if (custRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const customerName = custRes.rows[0].name;

    let locationName = "";
    if (locationId) {
      const locRes = await pool.query(`SELECT name FROM locations WHERE id = $1 AND customer_id = $2`, [
        locationId, customerId,
      ]);
      if (locRes.rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
      locationName = locRes.rows[0].name;
    }

    let token;
    try {
      token = await tokenForLocation(customerId, locationId, currentUser(req), hasPermission(req, "rmm.enrollment.manage"));
    } catch (err) {
      console.error("Agent-MSI:", err.message);
      return res.status(err.status || 500).json({ error: err.message });
    }

    await logAudit(pool, {
      customerId,
      customerName,
      entityType: "rmm_enrollment_profiles",
      entityName: locationName || customerName,
      action: "msi_downloaded",
      detail: `Installationsdatei heruntergeladen für ${[customerName, locationName].filter(Boolean).join(" – ")}`,
      actor: currentUser(req),
    });

    return sendMsiWithToken(res, { customerName, locationName, token });
  }

  app.get("/api/locations/:id/agent-msi", async (req, res) => {
    const { rows } = await pool.query(`SELECT customer_id FROM locations WHERE id = $1`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
    return serveAgentMsi(req, res, { customerId: rows[0].customer_id, locationId: Number(req.params.id) });
  });

  app.get("/api/customers/:id/agent-msi", async (req, res) =>
    serveAgentMsi(req, res, { customerId: Number(req.params.id), locationId: null })
  );

  // Dieselbe Datei ueber einen bestimmten Token — fuer den Fall, dass jemand mehrere Zugaenge je
  // Standort fuehren will (etwa einen befristeten fuer eine einmalige Aktion).
  app.get("/api/enrollment-profiles/:id/msi", async (req, res) => {
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
    const { rows } = await pool.query(
      `SELECT p.*, c.name AS customer_name, COALESCE(l.name, '') AS location_name
       FROM rmm_enrollment_profiles p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Zugang nicht gefunden" });
    const p = rows[0];
    if (!p.token_enc) {
      return res.status(409).json({ error: "Fuer diesen Zugang laesst sich keine Datei mehr erzeugen — bitte neu anlegen." });
    }
    if (p.revoked_at || !p.enabled) return res.status(410).json({ error: "Dieser Zugang ist widerrufen." });

    const token = decryptField(p.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", p.customer_id));
    if (!agentApi.isEnrollmentToken(token)) return res.status(409).json({ error: STALE_TOKEN_ERROR });

    // Als einzige der drei Download-Routen schrieb diese bisher keinen Verlaufseintrag — eine
    // herausgegebene Installationsdatei mit eingesetztem Token war damit nirgends nachvollziehbar.
    await logAudit(pool, {
      customerId: p.customer_id,
      customerName: p.customer_name,
      entityType: "rmm_enrollment_profiles",
      entityName: p.name,
      action: "msi_downloaded",
      detail: `Installationsdatei heruntergeladen (${[p.customer_name, p.location_name].filter(Boolean).join(" – ")})`,
      actor: currentUser(req),
    });

    return sendMsiWithToken(res, { customerName: p.customer_name, locationName: p.location_name, token });
  });

  // Der Paket-Weg ist seit dem 2026-09-22 der STANDARDWEG (AP-1, Hinweis 5 des RMM-Agenten): die
  // MSI im ZIP ist die unveränderte Datei, der Token reist im `Installieren.ps1` mit. Die
  // token-gepatchte MSI (`/api/enrollment-profiles/:id/msi`, `/api/locations/:id/agent-msi`) bleibt
  // als Zweitweg erreichbar, verliert aber nach dem nächsten `agent/build.sh` ihren Platzhalter und
  // antwortet dann mit einem ehrlichen Fehler. Deshalb führen Standort- und Kundenknopf in der
  // Oberfläche ab jetzt hierher.
  app.get("/api/enrollment-profiles/:id/package", async (req, res) => {
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
    const { rows } = await pool.query(
      `SELECT p.*, c.name AS customer_name, COALESCE(l.name, '') AS location_name
       FROM rmm_enrollment_profiles p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Token nicht gefunden" });
    return sendAgentPackage(req, res, rows[0]);
  });

  // Paket für einen Standort (oder den Kunden ohne Standort), ohne dass jemand vorher von Hand einen
  // Zugang ausstellen muss: `tokenForLocation` legt ihn beim ersten Download an oder verwendet den
  // vorhandenen wieder — genau die Mechanik, die der MSI-Knopf bisher hatte.
  async function servePackageForLocation(req, res, { customerId, locationId }) {
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
    const custRes = await pool.query(`SELECT name FROM customers WHERE id = $1`, [customerId]);
    if (custRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (locationId) {
      const locRes = await pool.query(`SELECT id FROM locations WHERE id = $1 AND customer_id = $2`, [locationId, customerId]);
      if (locRes.rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
    }
    try {
      await tokenForLocation(customerId, locationId, currentUser(req), hasPermission(req, "rmm.enrollment.manage"));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
    const { rows } = await pool.query(
      `SELECT p.*, c.name AS customer_name, COALESCE(l.name, '') AS location_name
       FROM rmm_enrollment_profiles p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.customer_id = $1 AND p.location_id IS NOT DISTINCT FROM $2
        AND p.enabled AND p.revoked_at IS NULL AND (p.expires_at IS NULL OR p.expires_at > now())
        AND p.token_enc <> ''
      ORDER BY p.created_at DESC`,
      [customerId, locationId]
    );
    const usable = firstUsableProfile(rows);
    if (!usable) return res.status(503).json({ error: "Es konnte kein Zugang für diesen Standort bereitgestellt werden." });
    return sendAgentPackage(req, res, usable.row);
  }

  app.get("/api/locations/:id/agent-paket", async (req, res) => {
    const { rows } = await pool.query(`SELECT customer_id FROM locations WHERE id = $1`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
    return servePackageForLocation(req, res, { customerId: rows[0].customer_id, locationId: Number(req.params.id) });
  });

  app.get("/api/customers/:id/agent-paket", async (req, res) =>
    servePackageForLocation(req, res, { customerId: Number(req.params.id), locationId: null })
  );

  async function sendAgentPackage(req, res, p) {
    if (!p.token_enc) return res.status(409).json({ error: "Für diesen Token ist kein Paket verfügbar — bitte neu ausstellen." });
    if (p.revoked_at || !p.enabled) return res.status(410).json({ error: "Dieser Token ist widerrufen." });

    const msi = agentFileInfo("msi");
    if (!msi) return res.status(503).json({ error: "Das Installationspaket steht auf dem Server gerade nicht bereit." });

    const token = decryptField(p.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", p.customer_id));
    if (!agentApi.isEnrollmentToken(token)) return res.status(409).json({ error: STALE_TOKEN_ERROR });
    const label = [p.customer_name, p.location_name].filter(Boolean).join(" – ");
    const base = `EMHA-Collector-${slugForFile(p.customer_name)}${p.location_name ? "-" + slugForFile(p.location_name) : ""}`;

    await logAudit(pool, {
      customerId: p.customer_id,
      customerName: p.customer_name,
      entityType: "rmm_enrollment_profiles",
      entityName: p.name,
      action: "package_downloaded",
      detail: `Installationspaket heruntergeladen (${label})`,
      actor: currentUser(req),
    });

    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${base}.zip"`);

    const archive = archiver("zip", { zlib: { level: 1 } });
    // Stufe 1 statt Standard: die MSI ist bereits komprimiert, staerkeres Packen kostet nur
    // Rechenzeit und bringt praktisch nichts.
    archive.on("error", (err) => {
      console.error("Paket konnte nicht erzeugt werden:", err);
      res.destroy();
    });
    archive.pipe(res);
    archive.file(msi.full, { name: "EmhaCollector.msi" });
    archive.append("\uFEFF" + installScript({ token, label, serverUrl: publicBaseUrl(req) }), { name: "Installieren.ps1" });
    archive.append(packageReadme({ label, base }), { name: "LIESMICH.txt" });
    archive.finalize();
  }

  function packageReadme({ label, base }) {
    return [
      `EMHA Collector — ${label}`,
      "",
      "Dieses Paket gehoert EINMAL auf eine Freigabe, die alle Rechner dieses Standorts",
      "erreichen. Jeder Rechner installiert dann von dort; nichts wird pro Geraet aus dem",
      "Internet geladen.",
      "",
      "Inhalt",
      "  EmhaCollector.msi   das Installationspaket (fuer alle Kunden identisch)",
      "  Installieren.ps1    dieses Standorts Token, startet die Installation",
      "",
      "Einzelner Rechner",
      "  Rechtsklick auf Installieren.ps1 -> Mit PowerShell ausfuehren (als Administrator).",
      "",
      "Verteilung per Gruppenrichtlinie",
      "  1. Ordner auf eine Freigabe legen, z. B. \\\\server\\software\\emha",
      "  2. Computerkonfiguration -> Richtlinien -> Windows-Einstellungen -> Skripts",
      "     -> Starten -> PowerShell-Skripts -> Hinzufuegen",
      "  3. Als Skript den UNC-Pfad zu Installieren.ps1 eintragen",
      "",
      "  Das Skript erkennt, dass der Collector schon installiert ist, und tut dann nichts.",
      "  Es darf also bei jedem Start laufen.",
      "",
      "Verteilung per Intune",
      "  Die MSI als Win32-App verpacken und als Installationsbefehl angeben:",
      "    msiexec /i EmhaCollector.msi /qn ENROLLMENT_TOKEN=<Token aus Installieren.ps1>",
      "",
      "Der Token in Installieren.ps1 gilt nur fuer diesen Kunden und Standort und laesst sich",
      `in der ${appName("doku")} jederzeit widerrufen.`,
      "",
    ].join("\r\n");
  }

  app.get("/api/enrollment-profiles/:id/script", async (req, res) => {
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
    const { rows } = await pool.query(
      `SELECT p.*, c.name AS customer_name, COALESCE(l.name, '') AS location_name
       FROM rmm_enrollment_profiles p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Token nicht gefunden" });
    const p = rows[0];

    if (!p.token_enc) {
      return res.status(409).json({
        error:
          "Für diesen Token ist kein Skript mehr verfügbar. Er wurde erzeugt, bevor das Skript eingeführt wurde — " +
          "bitte einen neuen Token ausstellen.",
      });
    }
    if (p.revoked_at || !p.enabled) return res.status(410).json({ error: "Dieser Token ist widerrufen." });

    const token = decryptField(p.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", p.customer_id));
    if (!agentApi.isEnrollmentToken(token)) return res.status(409).json({ error: STALE_TOKEN_ERROR });
    const label = [p.customer_name, p.location_name].filter(Boolean).join(" – ");

    await logAudit(pool, {
      customerId: p.customer_id,
      customerName: p.customer_name,
      entityType: "rmm_enrollment_profiles",
      entityName: p.name,
      action: "script_downloaded",
      detail: `Installationsskript heruntergeladen (${label})`,
      actor: currentUser(req),
    });

    const filename = `EMHA-Collector-${slugForFile(p.customer_name)}${
    p.location_name ? "-" + slugForFile(p.location_name) : ""
  }.ps1`;

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    // BOM voran: Windows PowerShell 5.1 liest eine Skriptdatei ohne BOM als ANSI, und dann werden
    // aus den Umlauten in den Meldungen Kraut und Rüben. PowerShell 7 ist das egal, 5.1 ist auf
    // Server 2016/2019 aber noch die Vorgabe.
    res.send("﻿" + installScript({ token, label, serverUrl: publicBaseUrl(req) }));
  });

  function slugForFile(value) {
    return String(value || "")
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/ä/gi, "ae").replace(/ö/gi, "oe").replace(/ü/gi, "ue").replace(/ß/g, "ss")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40);
  }

  // Absichtlich ein lesbares Skript und kein undurchsichtiger Einzeiler: wer es auf einem
  // Kundenserver als Administrator startet, soll vorher sehen können, was es tut.
  function installScript({ token, label, serverUrl }) {
    return `# EMHA Collector — Installation
# ${label}
#
# Als Administrator ausfuehren. Das Skript laedt das Installationspaket, installiert es still
# und richtet die geplanten Aufgaben ein. Danach meldet sich der Rechner alle fuenf Minuten.
#
# Erzeugt von ${serverUrl} — der Token unten gilt nur fuer diesen Kunden und Standort.

$ErrorActionPreference = 'Stop'

$Server = '${serverUrl}'
$Token  = '${token}'

if (-not ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()
        ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Error 'Bitte als Administrator ausfuehren (Rechtsklick auf PowerShell, "Als Administrator ausfuehren").'
    exit 1
}

# Schon eingerichtet? Dann nichts tun. Damit darf dieses Skript als Startskript in einer
# Gruppenrichtlinie bei JEDEM Rechnerstart laufen, ohne jedes Mal neu zu installieren und dabei
# einen weiteren Zaehler am Enrollment-Token zu verbrauchen.
$emhaData = Join-Path (Join-Path $env:ProgramData 'EMHA') 'Collector'
$credential = Join-Path $emhaData 'credential.bin'
if (Test-Path $credential) {
    Write-Host 'Der Collector ist auf diesem Rechner bereits eingerichtet — nichts zu tun.'
    exit 0
}

# Liegt das Installationspaket neben diesem Skript, wird genau das benutzt. Das ist der
# Normalfall bei der Verteilung: EINE Kopie auf einer Freigabe, von der alle Rechner des
# Standorts installieren. Nur wenn keine daneben liegt, wird sie einzeln geholt — sonst zoege
# jeder Rechner dieselben 12 MB ueber die Internetleitung des Kunden.
$local = Join-Path $PSScriptRoot 'EmhaCollector.msi'
$downloaded = $false

if (Test-Path $local) {
    $msi = $local
    Write-Host "Verwende $local"
} else {
    $msi = Join-Path $env:TEMP 'EmhaCollector.msi'
    $downloaded = $true
    Write-Host 'Kein Installationspaket daneben gefunden — lade es einzeln ...'
    try {
        # Der Token dient hier nur als Berechtigung zum Herunterladen; installiert wird er weiter unten.
        Invoke-WebRequest -Uri "$Server/api/agent/v1/installer/msi" \`
            -Headers @{ Authorization = "Bearer $Token" } \`
            -OutFile $msi -UseBasicParsing
    } catch {
        Write-Error "Download fehlgeschlagen: $($_.Exception.Message)"
        Write-Host  'Moegliche Ursachen: kein Internetzugang, oder der Token ist abgelaufen bzw. widerrufen.'
        exit 2
    }
}

Write-Host 'Installiere ...'
$p = Start-Process msiexec.exe -ArgumentList @(
    '/i', "\`"$msi\`"", '/qn', '/norestart',
    "ENROLLMENT_TOKEN=$Token",
    "SERVER_URL=$Server"
) -Wait -PassThru

if ($downloaded) { Remove-Item $msi -ErrorAction SilentlyContinue }

# 3010 heisst "erfolgreich, Neustart empfohlen" — kein Fehler.
if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) {
    Write-Error "Installation fehlgeschlagen (Code $($p.ExitCode))."
    exit $p.ExitCode
}

$exePath = Join-Path (Join-Path $env:ProgramFiles 'EMHA') 'Collector'
$exe = Join-Path $exePath 'EmhaCollector.exe'

# War dieselbe Version schon installiert (etwa nach einem Versuch mit abgelaufenem Token), laeuft
# msiexec nur als Wartung durch und die Einrichtung startet nicht. Dann hier nachholen.
if (-not (Test-Path $credential) -and (Test-Path $exe)) {
    Write-Host 'Paket war schon installiert — richte die Registrierung ein ...'
    & $exe --setup --enroll $Token --server $Server --quiet
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Registrierung fehlgeschlagen (Code $LASTEXITCODE) — Protokoll: $(Join-Path $emhaData 'collector.log')"
        exit 3
    }
}

Write-Host ''
Write-Host 'Fertig. Status:'
& $exe --status
Write-Host ''
Write-Host 'Der Rechner sollte jetzt in der ${appName("doku")} unter diesem Standort auftauchen.'
`;
  }


  return { packageAvailability };
};
