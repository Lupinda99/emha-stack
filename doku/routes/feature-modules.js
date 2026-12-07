// Eingehängte Fachmodule: Dokumente, Monatsbericht, Netzwerkplan, Assets, Fristen, M365, Werkzeuge
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const { decryptField, fieldAad } = require("../crypto-fields");
const documentsRoutes = require("../documents-routes");
const assetsRoutes = require("../assets-routes");
const toolsRoutes = require("../tools-routes");

module.exports = function register(app, deps) {
  const { DATE_FIELD_LABELS, DOMAIN, PDF_ACCENT, PDF_ACCENT_LIGHT, PDF_BORDER, PDF_MARGIN, PDF_MUTED,
    PDF_TEXT, RECORD_TYPE_REGISTRY, currentUser, customerNameOf, dateFieldValue, decryptIfAllowed,
    expiringCredentialRows, expiringLicenseRows, getPermissions, hasPermission, insertRecordRow, isAdminReq,
    logAudit, pdfBrandingFor, pdfFooter, pdfHeaderBand, pdfNewDoc, pdfSectionHeading, pdfTable, pdfToBuffer,
    pool, registerAttachmentRoutes, requirePermission, viaAssistant } = deps;

  // --- Kundendokumente (2026-09-21) -------------------------------------------------------------
  // Erst hier registriert, nicht oben bei agentApi/rmmRoutes: die PDF-Hilfen und ihre Farbkonstanten
  // stehen weiter oben in diesem Abschnitt und sind `const` — ein Zugriff vor ihrer Definition wäre
  // ein ReferenceError beim Start (TDZ), nicht erst beim ersten Export.
  documentsRoutes.register(app, {
    pool,
    logAudit,
    currentUser,
    isAdminReq,
    customerNameOf,
    viaAssistant,
    registerAttachmentRoutes,
    pdf: {
      newDoc: pdfNewDoc,
      headerBand: pdfHeaderBand,
      brandingFor: pdfBrandingFor,
      footer: pdfFooter,
      toBuffer: pdfToBuffer,
      margin: PDF_MARGIN,
      colors: { accent: PDF_ACCENT, accentLight: PDF_ACCENT_LIGHT, text: PDF_TEXT, muted: PDF_MUTED, border: PDF_BORDER },
    },
  });

  // --- RMM-Monatsbericht (Ausbau-Playbook 2026-09-24, Paket E) -----------------------------------
  // Ebenfalls erst hier registriert, aus demselben Grund wie documentsRoutes direkt darüber (TDZ der
  // PDF-Farbkonstanten). Geräte/Patchstand/Alarme/Speicherplatz je Kunde als PDF mit Logos — Route
  // in der RMM-Ansicht eines Kunden und als ZIP für alle Kunden; automatischer Versand am 1. jedes
  // Monats (Muster wie deadlineDigest oben, hier mit eigenen PDF-Abhängigkeiten).
  const rmmMonthlyReportRoutes = require("../rmm/rmm-monthly-report-routes");
  const RMM_MONTHLY_REPORT_PDF = {
    newDoc: pdfNewDoc,
    headerBand: pdfHeaderBand,
    brandingFor: pdfBrandingFor,
    footer: pdfFooter,
    toBuffer: pdfToBuffer,
    table: pdfTable,
    sectionHeading: pdfSectionHeading,
    margin: PDF_MARGIN,
    colors: { accent: PDF_ACCENT, accentLight: PDF_ACCENT_LIGHT, text: PDF_TEXT, muted: PDF_MUTED, border: PDF_BORDER },
  };
  rmmMonthlyReportRoutes.register(app, { pool, requirePermission, logAudit, currentUser, pdf: RMM_MONTHLY_REPORT_PDF });
  // Grundschutz lesen und als PDF nachweisen (Paket G2): dieselben PDF-Hilfen wie der Monatsbericht.
  require("../lib/compliance-routes").register(app, { pool, requirePermission, logAudit, currentUser, pdf: RMM_MONTHLY_REPORT_PDF });
  // Köderdateien lesen (Paket H4): Karte der Geräteseite. Die Meldungen nimmt agent-extras.js an.
  require("../lib/canary-routes").register(app, { pool, requirePermission });
  // Inventar-Tiefe ab Agent 2.9 (Migration 080): Geräteseite › Details. Gespeichert wird im Inventar-Eingang.
  require("../lib/hardware-routes").register(app, { pool, requirePermission });
  const rmmMonthlyReportJob = rmmMonthlyReportRoutes.createMonthlyReportJob({
    listCustomers: () => rmmMonthlyReportRoutes.customersWithAgents(pool),
    buildReport: (customerId, month, opts) => rmmMonthlyReportRoutes.buildMonthlyReport(pool, customerId, month, opts),
    buildPdf: (report) => rmmMonthlyReportRoutes.buildReportPdf(RMM_MONTHLY_REPORT_PDF, report),
    notify: require("@emha/stack-core/stack-mail").notify,
    centralOf: require("../lib/notify-audience").centralLookup(pool),
    baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
  });
  rmmMonthlyReportJob.start();

  // --- Netzwerkplan (Ausbau-Playbook 2026-09-24, Paket R) -----------------------------------------
  // Ebenfalls erst hier registriert, aus demselben Grund wie documentsRoutes/rmmMonthlyReportRoutes
  // direkt darüber (TDZ der PDF-Farbkonstanten). Reines Lesen (JSON + SVG-/PDF-Export), keine eigene
  // Rechteprüfung — siehe network-plan-routes.js Dateikopf.
  const networkPlanRoutes = require("../network-plan-routes");
  networkPlanRoutes.register(app, {
    pool,
    logAudit,
    currentUser,
    viaAssistant,
    pdf: {
      newDoc: pdfNewDoc,
      headerBand: pdfHeaderBand,
      brandingFor: pdfBrandingFor,
      footer: pdfFooter,
      toBuffer: pdfToBuffer,
      margin: PDF_MARGIN,
      colors: { accent: PDF_ACCENT, accentLight: PDF_ACCENT_LIGHT, text: PDF_TEXT, muted: PDF_MUTED, border: PDF_BORDER, ok: "#3f7d4e", danger: "#b42332", unwiredBorder: "#b45309" },
    },
  });

  // --- Flexible Assets, Verknüpfungen, Ablauf (2026-09-21) ---------------------------------------
  // expiringLicenses/expiringCredentials reichen die vorhandene Ablauflogik herein, statt sie im
  // neuen Modul ein zweites Mal hinzuschreiben (siehe expiringLicenseRows/expiringCredentialRows
  // weiter oben).
  assetsRoutes.register(app, {
    pool,
    logAudit,
    currentUser,
    isAdminReq,
    customerNameOf,
    viaAssistant,
    registerAttachmentRoutes,
    expiringLicenses: expiringLicenseRows,
    expiringCredentials: expiringCredentialRows,
  });

  // --- Fristen-Erinnerungen: Fristart-Vorgaben + Frist-Überschreibungen (Welle 3, Paket I) -------
  require("../deadline-reminder-routes").register(app, { pool, logAudit, currentUser, isAdminReq });

  // --- Microsoft 365 (Tiefe-Runde, Paket M365): Abgleich über settings, nur Vorschläge -----------
  // createRecord legt über denselben Weg wie die Oberfläche an (insertRecordRow: Verschlüsselung,
  // Verlauf) — der Import schreibt it_users/licenses ausschließlich, wenn ein Mensch übernimmt.
  {
    const m365 = require("../lib/m365-sync");
    const settingsM365 = m365.createSettingsM365Client();
    const m365Sync = m365.createM365Sync({ pool, settings: settingsM365, logAudit });
    require("../m365-routes").register(app, {
      pool, requirePermission, hasPermission, logAudit, currentUser, sync: m365Sync, settings: settingsM365,
      createRecord: async (req, urlSegment, customerId, body, detail) => {
        const rt = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === urlSegment);
        return insertRecordRow(req, rt, customerId, await customerNameOf(customerId), body, currentUser(req), detail);
      },
      // Ändern auf demselben Weg wie PATCH /api/<typ>/:id: nur Felder des Datensatztyps (nie das
      // verschlüsselte), Datumsfelder über dateFieldValue, derselbe Verlaufseintrag "updated".
      updateRecord: async (req, urlSegment, id, fields, detail) => {
        const rt = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === urlSegment);
        const existing = (await pool.query(`SELECT * FROM ${rt.table} WHERE id = $1`, [id])).rows[0];
        if (!existing) return null;
        const keys = Object.keys(fields).filter((f) => rt.fields.includes(f) && f !== rt.encryptedField);
        if (!keys.length) return existing;
        const values = keys.map((f) => (rt.dateFields.includes(f) ? dateFieldValue(f, fields[f], DATE_FIELD_LABELS[f]) : String(fields[f] ?? "").trim()));
        const { rows } = await pool.query(
          `UPDATE ${rt.table} SET ${keys.map((f, i) => `${f} = $${i + 1}`).join(", ")} WHERE id = $${keys.length + 1} RETURNING *`,
          [...values, id]
        );
        await logAudit(pool, {
          customerId: existing.customer_id, customerName: await customerNameOf(existing.customer_id),
          entityType: rt.entityType, entityName: rows[0][rt.nameField] || rt.entityLabel,
          action: "updated", detail, actor: currentUser(req),
        });
        return rows[0];
      },
    });
    m365Sync.start();
  }

  // --- Werkzeuge: IP-Plan, Reifegrad, Notfallblatt, Checklisten (Spec Runde 3 §6) -----------------
  // Wie die beiden Router darüber: Rechte, Verlauf und Entschlüsselung kommen von hier herein, damit
  // es genau eine Rechteprüfung und genau ein Audit gibt. expiringLicenses ist dieselbe Funktion,
  // die assetsRoutes bekommt — die Ablauflogik existiert nur einmal.
  const toolsApi = toolsRoutes.register(app, {
    pool,
    logAudit,
    currentUser,
    getPermissions,
    decryptIfAllowed,
    decryptField,
    fieldAad,
    customerNameOf,
    viaAssistant,
    expiringLicenses: expiringLicenseRows,
    // Rückverweis Notfallblatt -> emergency (Paket K, 2026-09-24): nur der Domain-Name, der Link
    // selbst entsteht in tools-routes.js aus central_id — kein neuer Endpunkt, keine Abhängigkeit
    // von emergency zur Laufzeit (derselbe Deep-Link, den emergency selbst für seine
    // Kundenstamm-Kachel benutzt: https://emergency.<domain>/?customer=<centralId>).
    domain: DOMAIN,
  });


  return { toolsApi };
};
