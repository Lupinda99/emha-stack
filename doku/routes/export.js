// Export: IT-Doku-PDF, Schrank-PDFs, ZIP
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const { decryptField, fieldAad } = require("../crypto-fields");
const rateLimit = require("../rate-limit");
const PDFDocument = require("pdfkit");
const archiver = require("archiver");
const rackModel = require("../public/racks-model");
const rackPatch = require("../public/racks-patch");
const rackCables = require("../public/racks-cables");
const { TYPE_WORDS } = require("../public/racks-quickadd");
const cableLog = require("../lib/cable-log");

module.exports = function register(app, deps) {
  const { DOMAIN, branding, connectionsForCustomer, currentUser, decryptIfAllowed, drawLogos, getPermissions, getRackFullData,
    logAudit, pool, racksForCustomer, requirePermission, roomsForCustomer } = deps;

  // --- "Alles exportieren": IT-Dokumentation + je ein Schrank-PDF, gebündelt als ZIP ---
  // Real downloadable files a technician can file away or attach to an email — unlike the
  // window.print()-based "Drucken"/"Drucken / Exportieren" buttons elsewhere in this app, which only
  // ever open the browser's own print dialog and can't produce a file on their own. Built with
  // pdfkit (pure JS, no headless-browser dependency), same brand palette/header-band/footer
  // convention as know.emha.app's single-entry PDF export so a PDF from either app reads as the
  // same product. Landscape, not portrait: these are wide record tables (up to 6-10 columns), and a
  // first cut at portrait A4 made column headers wrap letter-by-letter ("BENUTZE\nR") — landscape
  // plus per-column weights (below) fixes that with room to spare.
  const PDF_ACCENT = "#1f4e79";
  const PDF_ACCENT_LIGHT = "#cfe0ee";
  const PDF_TEXT = "#171b20";
  const PDF_MUTED = "#586573";
  const PDF_BORDER = "#dce2e8";
  const PDF_MARGIN = 40;

  // Alpine's font-dejavu package (installed in the Dockerfile) — an actual embedded Unicode TTF,
  // used everywhere below instead of pdfkit's built-in "Helvetica". The standard font only carries
  // WinAnsiEncoding with no ToUnicode CMap, so a German umlaut renders as a real glyph but extracts
  // as "�" via pdftotext or copy-paste in some viewers; an embedded TTF has neither problem.
  const PDF_FONT_DIR = "/usr/share/fonts/dejavu";
  // `layout` ist neu (Kundendokumente, 2026-09-21): breite Datensatztabellen brauchen Querformat,
  // ein Fließtext-Dokument dagegen Hochformat — 800 pt breite Textzeilen liest niemand gern.
  // Ohne Argument bleibt es beim bisherigen Querformat, alle bestehenden Aufrufe sind unverändert.
  // `size` ist neu (Netzwerkplan, Paket R 2026-09-24): A4 oder A3, beide quer wählbar — alle
  // bestehenden Aufrufe lassen den Parameter weg und bekommen wie bisher A4.
  function pdfNewDoc(layout, size) {
    const doc = new PDFDocument({ size: size || "A4", layout: layout || "landscape", margin: PDF_MARGIN, bufferPages: true });
    doc.registerFont("Body", `${PDF_FONT_DIR}/DejaVuSans.ttf`);
    doc.registerFont("Body-Bold", `${PDF_FONT_DIR}/DejaVuSans-Bold.ttf`);
    return doc;
  }

  // Logos (IT-Betrieb links, Kunde rechts) kommen aus doc.stackBranding — der Aufrufer setzt es nach
  // pdfNewDoc() über pdfBrandingFor(customerId). Ohne Logos bleibt das Band wie bisher.
  function pdfHeaderBand(doc, title, subtitle) {
    const pageWidth = doc.page.width;
    doc.rect(0, 0, pageWidth, 76).fill(PDF_ACCENT);
    const logos = drawLogos(doc, doc.stackBranding, { x: PDF_MARGIN, y: 12, width: pageWidth - PDF_MARGIN * 2, height: 52 });
    const textX = PDF_MARGIN + logos.leftWidth;
    const textW = pageWidth - PDF_MARGIN * 2 - logos.leftWidth - logos.rightWidth;
    doc.fillColor("white").font("Body-Bold").fontSize(11).text((doc.stackBranding && doc.stackBranding.companyName) || `doku.${DOMAIN}`, textX, 22, { lineBreak: false, width: textW, ellipsis: true });
    doc.font("Body").fontSize(9).fillColor(PDF_ACCENT_LIGHT).text(subtitle, textX, 38, { lineBreak: false, width: textW, ellipsis: true });
    doc
      .fillColor(PDF_TEXT)
      .font("Body-Bold")
      .fontSize(16)
      .text(title, PDF_MARGIN, 100, { width: pageWidth - PDF_MARGIN * 2 });
    doc.moveDown(0.5);
    doc
      .moveTo(PDF_MARGIN, doc.y)
      .lineTo(pageWidth - PDF_MARGIN, doc.y)
      .strokeColor(PDF_BORDER)
      .lineWidth(1)
      .stroke();
    doc.moveDown(0.5);
  }

  // Added to every buffered page only once the final page count is known — see know.emha.app's own
  // copy of this pattern for why every call here needs an explicit x/y with lineBreak:false (a
  // footer sitting inside the bottom margin otherwise trips pdfkit's own "does this fit" check and
  // silently inserts blank pages).
  function pdfFooter(doc) {
    const pageWidth = doc.page.width;
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const footerY = doc.page.height - 34;
      doc
        .moveTo(PDF_MARGIN, footerY)
        .lineTo(pageWidth - PDF_MARGIN, footerY)
        .strokeColor(PDF_BORDER)
        .lineWidth(0.75)
        .stroke();
      doc.font("Body").fontSize(8).fillColor(PDF_MUTED);
      doc.text(`Generiert am ${new Date().toLocaleDateString("de-DE")}`, PDF_MARGIN, footerY + 7, { lineBreak: false });
      const pageLabel = `Seite ${i - range.start + 1} / ${range.count}`;
      doc.text(pageLabel, pageWidth - PDF_MARGIN - doc.widthOfString(pageLabel), footerY + 7, { lineBreak: false });
    }
  }

  function pdfSectionHeading(doc, label) {
    if (doc.y > doc.page.height - doc.page.margins.bottom - 50) doc.addPage();
    doc.moveDown(0.8);
    // Immer am linken Rand: nach einer Tabelle steht doc.x sonst noch auf der letzten Spalte.
    doc.x = PDF_MARGIN;
    doc.font("Body-Bold").fontSize(9).fillColor(PDF_ACCENT).text(label.toUpperCase(), { characterSpacing: 0.6 });
    doc.moveDown(0.25);
  }

  // Zwischenüberschrift innerhalb eines Abschnitts (die Kategorien im Abschnitt „Zugänge", siehe
  // EXPORT_RECORD_TYPES.groupBy). Bewusst kleiner und gedeckt statt in Akzentfarbe, damit auf einen
  // Blick erkennbar bleibt, was Abschnitt und was Unterteilung ist.
  function pdfSubHeading(doc, label) {
    if (doc.y > doc.page.height - doc.page.margins.bottom - 50) doc.addPage();
    doc.moveDown(0.45);
    doc.x = PDF_MARGIN;
    doc.font("Body-Bold").fontSize(8).fillColor(PDF_MUTED).text(label, { characterSpacing: 0.4 });
    doc.moveDown(0.2);
  }

  // Minimal manually-paginated table — pdfkit has no table primitive of its own. `columns` is
  // [{ label, weight }], each column's pixel width is its share of `weight` out of the total. A
  // row is `{ cells: string[], extra?: string }` — `extra`, when given, prints as one small muted
  // line under the row (used for a record type's lower-priority fields, the PDF's equivalent of the
  // on-screen "⋯" popover for the same fields — see RECORD_TYPES' `compact` flag in app.js).
  function pdfTable(doc, { x, width, columns, rows }) {
    const totalWeight = columns.reduce((s, c) => s + c.weight, 0);
    const colWidths = columns.map((c) => (c.weight / totalWeight) * width);
    const cellPad = 6;

    // Alle Kopfzellen auf dieselbe Zeile: doc.text() schiebt doc.y nach jeder Zelle weiter, deshalb
    // die Startzeile festhalten und danach um die höchste Zelle weiterrücken (sonst Treppenstufen).
    function drawHeaderRow() {
      doc.font("Body-Bold").fontSize(7.5).fillColor(PDF_ACCENT);
      const top = doc.y;
      let cx = x;
      let tallest = 0;
      columns.forEach((c, i) => {
        const label = c.label.toUpperCase();
        doc.text(label, cx, top, { width: colWidths[i] - cellPad });
        tallest = Math.max(tallest, doc.heightOfString(label, { width: colWidths[i] - cellPad }));
        cx += colWidths[i];
      });
      doc.x = x;
      doc.y = top + tallest;
      doc.moveDown(0.5);
      doc.moveTo(x, doc.y).lineTo(x + width, doc.y).strokeColor(PDF_BORDER).lineWidth(0.75).stroke();
      doc.moveDown(0.3);
    }

    if (rows.length === 0) {
      doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text("Keine Einträge.");
      doc.moveDown(0.6);
      return;
    }

    drawHeaderRow();
    for (const row of rows) {
      const cellTexts = row.cells.map((v) => (v === null || v === undefined || v === "" ? "—" : String(v)));
      doc.font("Body").fontSize(8.5);
      const cellHeights = cellTexts.map((t, i) => doc.heightOfString(t, { width: colWidths[i] - cellPad }));
      const rowHeight = Math.max(...cellHeights, 11);
      const extraHeight = row.extra
        ? doc.font("Body").fontSize(7.5).heightOfString(row.extra, { width: width - cellPad }) + 4
        : 0;
      const totalHeight = rowHeight + extraHeight;
      if (doc.y + totalHeight + 8 > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        drawHeaderRow();
      }
      const rowTop = doc.y;
      let cx = x;
      doc.font("Body").fontSize(8.5).fillColor(PDF_TEXT);
      cellTexts.forEach((t, i) => {
        doc.text(t, cx, rowTop, { width: colWidths[i] - cellPad });
        cx += colWidths[i];
      });
      let y = rowTop + rowHeight;
      if (row.extra) {
        doc.font("Body").fontSize(7.5).fillColor(PDF_MUTED).text(row.extra, x, y + 3, { width: width - cellPad });
        y += extraHeight;
      }
      doc.y = y + 8;
      doc.moveTo(x, doc.y - 4).lineTo(x + width, doc.y - 4).strokeColor(PDF_BORDER).lineWidth(0.4).stroke();
    }
    doc.x = x;
    doc.moveDown(0.5);
  }

  function pdfToBuffer(doc) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      doc.on("data", (chunk) => chunks.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);
    });
  }

  const NETWORK_OVERVIEW_GROUPS_EXPORT = [
    { key: "network", label: "Netzwerk" },
    { key: "domain", label: "Domäne" },
    { key: "systems", label: "Systeme & Dienste" },
  ];
  // WLANs moved to their own table (2026-09-15, see the `wlans` schema/routes) — rendered as its own
  // small table right after these groups in buildItDokuPdfBuffer, not as fields here.
  const NETWORK_OVERVIEW_LAYOUT_EXPORT = [
    { name: "oeffentliche_ip", label: "Öffentliche IP", group: "network" },
    { name: "ip_adressbereich", label: "IP-Adressbereich", group: "network" },
    { name: "dhcp_bereich", label: "DHCP-Bereich", group: "network" },
    { name: "dns", label: "DNS", group: "network" },
    { name: "gateway", label: "Gateway", group: "network" },
    { name: "domaene", label: "Domäne", group: "domain" },
    { name: "domaenen_admin", label: "Domänen-Admin", group: "domain" },
    { name: "domaenen_admin_passwort", label: "Domänen-Admin-Passwort", group: "domain" },
    { name: "telefonanlage", label: "Telefonanlage", group: "systems" },
    { name: "telefonanlage_link", label: "Telefonanlage-Link", group: "systems" },
    { name: "mailsystem", label: "Mailsystem", group: "systems" },
    { name: "azure_connect", label: "Azure Connect", group: "systems" },
    { name: "backup", label: "Backup", group: "systems" },
    { name: "managed_service", label: "Managed Service", group: "systems" },
    { name: "cloud_bundle", label: "Cloud-Bundle", group: "systems" },
  ];

  // Mirrors app.js's RECORD_TYPES field/label/compact config (kept in sync by hand — small and
  // rarely changes) so the PDF's tables read the same as the on-screen ones, without needing a
  // shared module between the browser bundle and this server file. `encryptedField` must match the
  // same table's registerRecordType() call above exactly — it is the only column actually decrypted.
  // `compact` fields (mirroring the on-screen "⋯" popover fields) print as a muted sub-line under
  // each row instead of their own column — general_devices/it_users have too many fields to all fit
  // as columns even in landscape.
  const EXPORT_RECORD_TYPES = [
    {
      table: "vlans",
      label: "VLANs",
      encryptedField: "bemerkung",
      fields: [
        { name: "vlan_id", label: "VLAN-ID", weight: 0.6 },
        { name: "name", label: "Name / Zweck", weight: 1.4 },
        { name: "bemerkung", label: "Bemerkung", weight: 2.4 },
      ],
    },
    {
      table: "general_devices",
      label: "Geräte",
      encryptedField: "passwort",
      secret: true,
      fields: [
        { name: "name", label: "Name", weight: 1.4 },
        { name: "ip_adresse", label: "IP-Adresse", weight: 1 },
        { name: "geraetetyp", label: "Typ", weight: 1 },
        { name: "location_id", label: "Standort", resolve: "location", weight: 1 },
        { name: "username", label: "Benutzer", weight: 1 },
        { name: "passwort", label: "Passwort", weight: 1 },
        { name: "id", label: "Tags", resolve: "tags", tagType: "general_device", compact: true },
        { name: "standort", label: "Standort (Import)", compact: true },
        { name: "os", label: "OS", compact: true },
        { name: "mac_adresse", label: "MAC", compact: true },
        { name: "bemerkungen", label: "Bemerkungen", compact: true },
        { name: "linked_device_id", label: "Rack-Gerät", resolve: "rackDevice", compact: true },
      ],
    },
    {
      table: "it_users",
      label: "Benutzer",
      encryptedField: "passwort",
      secret: true,
      fields: [
        { name: "benutzer", label: "Benutzer", weight: 1.2 },
        { name: "passwort", label: "Passwort", weight: 1 },
        { name: "linked_general_device_id", label: "Gerät", resolve: "generalDevice", weight: 1.4 },
        { name: "email", label: "E-Mail", compact: true },
        { name: "sonstiges", label: "Sonstiges", compact: true },
        { name: "id", label: "Tags", resolve: "tags", tagType: "it_user", compact: true },
      ],
    },
    // Zugänge (Migration 021): ein Abschnitt statt der früheren zwei („Provider" und
    // „Zugangsdaten"), innerhalb davon eine eigene Tabelle je Kategorie. Ohne die Gruppierung stünden
    // Internetanbieter und Firewall-Konto in derselben Liste — genau die Übersicht, die die
    // Zusammenlegung sonst kostet. `kundennummer` ist die Spalte, die vom Provider-Datensatz
    // übriggeblieben ist; für die anderen Kategorien bleibt sie meist leer.
    {
      table: "access_credentials",
      label: "Zugänge",
      encryptedField: "passwort",
      secret: true,
      groupBy: {
        field: "kategorie",
        order: ["provider", "anwendung", "portal", "sonstiges"],
        labels: { provider: "Provider", anwendung: "Anwendung", portal: "Portal", sonstiges: "Sonstiges" },
      },
      fields: [
        { name: "anwendung", label: "Anwendung / Anbieter", weight: 1.2 },
        { name: "portal", label: "Portal / URL", weight: 1.4 },
        { name: "benutzer", label: "Benutzer", weight: 1 },
        { name: "passwort", label: "Passwort", weight: 1 },
        { name: "kundennummer", label: "Kundennr.", weight: 0.9 },
        { name: "bemerkung", label: "Bemerkung", weight: 1.6 },
        { name: "id", label: "Tags", resolve: "tags", tagType: "access_credential", compact: true },
      ],
    },
    {
      table: "licenses",
      label: "Lizenzen",
      encryptedField: "bemerkung_user_passwort",
      secret: true,
      fields: [
        { name: "produkt", label: "Produkt", weight: 1.2 },
        { name: "lizenz", label: "Lizenz / Key", weight: 1.4 },
        { name: "ablaufdatum", label: "Läuft ab", date: true, weight: 0.8 },
        { name: "installiert_auf", label: "Installiert auf", weight: 1.2 },
        { name: "sonstiges", label: "Sonstiges", weight: 1.2 },
        { name: "bemerkung_user_passwort", label: "Bemerkung", weight: 1.4 },
        { name: "id", label: "Tags", resolve: "tags", tagType: "license", compact: true },
      ],
    },
  ];

  function exportFieldValue(item, f, maps) {
    if (f.resolve === "rackDevice") {
      const d = maps.rackDevices.get(String(item[f.name]));
      return d ? `${d.rack_name} · ${d.name}` : "";
    }
    if (f.resolve === "generalDevice") {
      const d = maps.generalDevices.get(String(item[f.name]));
      return d ? d.name : "";
    }
    if (f.resolve === "location") {
      const l = maps.locations.get(String(item[f.name]));
      return l ? l.name : "";
    }
    if (f.resolve === "tags") return (maps.tags.get(`${f.tagType}:${item.id}`) || []).join(", ");
    if (f.date) return item[f.name] ? new Date(item[f.name]).toLocaleDateString("de-DE") : "";
    return item[f.name] || "";
  }

  // Logos für einen doku-Kunden (lokale id → central_id → stack-branding). Scheitert still.
  async function pdfBrandingFor(customerId) {
    try {
      const { rows } = await pool.query("SELECT central_id FROM customers WHERE id = $1", [customerId]);
      const [b, companyName] = await Promise.all([
        branding.load(rows[0] ? rows[0].central_id : null),
        require("@emha/stack-core/stack-mail").companyName(),
      ]);
      return b ? { ...b, companyName } : { companyName };
    } catch {
      return null;
    }
  }

  async function buildItDokuPdfBuffer(req, customerId, customerName) {
    const [locationsRes, rackDevicesRes, generalDevicesRes] = await Promise.all([
      pool.query(`SELECT id, name FROM locations WHERE customer_id = $1 ORDER BY name`, [customerId]),
      pool.query(
        `SELECT d.id, d.name, r.name AS rack_name FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1`,
        [customerId]
      ),
      pool.query(`SELECT id, name FROM general_devices WHERE customer_id = $1`, [customerId]),
    ]);
    // Tags for every taggable row of this customer in one query, keyed "<entity_type>:<id>" — the
    // export renders them as a muted sub-line (see EXPORT_RECORD_TYPES), so a handed-over PDF carries
    // the same grouping the app shows rather than silently dropping it.
    const tagRows = await pool.query(
      `SELECT a.entity_type, a.entity_id, t.name FROM tag_assignments a JOIN tags t ON t.id = a.tag_id
     WHERE t.customer_id = $1 ORDER BY lower(t.name)`,
      [customerId]
    );
    const tagMap = new Map();
    for (const r of tagRows.rows) {
      const key = `${r.entity_type}:${r.entity_id}`;
      if (!tagMap.has(key)) tagMap.set(key, []);
      tagMap.get(key).push(r.name);
    }
    const maps = {
      rackDevices: new Map(rackDevicesRes.rows.map((d) => [String(d.id), d])),
      generalDevices: new Map(generalDevicesRes.rows.map((d) => [String(d.id), d])),
      locations: new Map(locationsRes.rows.map((l) => [String(l.id), l])),
      tags: tagMap,
    };

    const doc = pdfNewDoc();
    doc.stackBranding = await pdfBrandingFor(customerId);
    const bufferPromise = pdfToBuffer(doc);
    pdfHeaderBand(doc, "IT-Dokumentation", customerName);
    const contentWidth = doc.page.width - PDF_MARGIN * 2;

    // One Netzwerkübersicht per Standort now (2026-09-15) — a customer with just the one
    // auto-created "Hauptstandort" (the common case) gets no extra heading noise; more than one
    // location gets its own named sub-heading so the export stays unambiguous about which site each
    // block of fields belongs to.
    for (const loc of locationsRes.rows) {
      const { rows } = await pool.query(`SELECT * FROM network_overview WHERE location_id = $1`, [loc.id]);
      const overview = rows[0] || {};
      const groups = NETWORK_OVERVIEW_GROUPS_EXPORT.map((g) => ({
        ...g,
        fields: NETWORK_OVERVIEW_LAYOUT_EXPORT.filter((f) => f.group === g.key)
          .map((f) => ({
            ...f,
            value: f.name === "domaenen_admin_passwort" ? decryptIfAllowed(req, overview[f.name], fieldAad("network_overview", f.name, customerId)) : overview[f.name],
          }))
          .filter((f) => f.value),
      })).filter((g) => g.fields.length > 0);
      if (groups.length === 0) continue;
      if (locationsRes.rows.length > 1) pdfSectionHeading(doc, `Standort: ${loc.name}`);
      for (const g of groups) {
        const withValues = g.fields;
        pdfSectionHeading(doc, g.label);
        // Two-up grid (landscape has room) rather than one label:value pair per line.
        const colWidth = contentWidth / 2 - 12;
        for (let i = 0; i < withValues.length; i += 2) {
          const pair = [withValues[i], withValues[i + 1]].filter(Boolean);
          const rowHeight = Math.max(
            ...pair.map((f) => doc.font("Body-Bold").fontSize(9.5).heightOfString(f.value, { width: colWidth })),
            14
          );
          if (doc.y + rowHeight + 22 > doc.page.height - doc.page.margins.bottom) doc.addPage();
          const rowTop = doc.y;
          pair.forEach((f, j) => {
            const cx = PDF_MARGIN + j * (colWidth + 24);
            doc.font("Body").fontSize(7.5).fillColor(PDF_MUTED).text(f.label, cx, rowTop, { width: colWidth, lineBreak: false });
            doc.font("Body-Bold").fontSize(9.5).fillColor(PDF_TEXT).text(f.value, cx, rowTop + 11, { width: colWidth });
          });
          doc.y = rowTop + rowHeight + 20;
        }
      }
      // WLANs (2026-09-15): own small table per Standort, right after its Netzwerkübersicht groups.
      const wlanRes = await pool.query(`SELECT * FROM wlans WHERE location_id = $1 ORDER BY id`, [loc.id]);
      if (wlanRes.rows.length > 0) {
        pdfSectionHeading(doc, "WLAN");
        const wlanAad = fieldAad("wlans", "passwort", customerId);
        pdfTable(doc, {
          x: PDF_MARGIN,
          width: contentWidth,
          columns: [
            { label: "SSID", weight: 1.4 },
            { label: "Passwort", weight: 1 },
            { label: "Verschlüsselung", weight: 1 },
          ],
          rows: wlanRes.rows.map((w) => ({
            cells: [w.ssid, decryptIfAllowed(req, w.passwort, wlanAad), w.verschluesselung],
          })),
        });
      }
    }

    for (const rt of EXPORT_RECORD_TYPES) {
      const { rows } = await pool.query(`SELECT * FROM ${rt.table} WHERE customer_id = $1 ORDER BY id`, [customerId]);
      const rtAad = fieldAad(rt.table, rt.encryptedField, customerId);
      const decrypted = rows.map((r) => ({
        ...r,
        [rt.encryptedField]: rt.secret ? decryptIfAllowed(req, r[rt.encryptedField], rtAad) : decryptField(r[rt.encryptedField], rtAad),
      }));
      const mainFields = rt.fields.filter((f) => !f.compact);
      const extraFields = rt.fields.filter((f) => f.compact);
      const renderTable = (items) =>
        pdfTable(doc, {
          x: PDF_MARGIN,
          width: contentWidth,
          columns: mainFields.map((f) => ({ label: f.label, weight: f.weight || 1 })),
          rows: items.map((item) => ({
            cells: mainFields.map((f) => exportFieldValue(item, f, maps)),
            extra:
              extraFields.length > 0
                ? extraFields
                    .map((f) => `${f.label}: ${exportFieldValue(item, f, maps) || "—"}`)
                    .join("   ·   ")
                : undefined,
          })),
        });

      pdfSectionHeading(doc, rt.label);
      if (!rt.groupBy) {
        renderTable(decrypted);
        continue;
      }
      // Eine Tabelle je Kategorie, in fester Reihenfolge; leere Kategorien bleiben ganz weg, statt
      // eine Überschrift über eine leere Tabelle zu setzen. Ein Wert außerhalb der Liste kann es
      // wegen des CHECK aus Migration 021 nicht geben — sollte er doch einmal auftauchen, landet er
      // unter „Sonstiges" und fällt damit nicht aus dem Export heraus.
      const groups = new Map(rt.groupBy.order.map((k) => [k, []]));
      const fallbackKey = rt.groupBy.order[rt.groupBy.order.length - 1];
      for (const item of decrypted) {
        const key = String(item[rt.groupBy.field] || "");
        (groups.get(key) || groups.get(fallbackKey)).push(item);
      }
      for (const key of rt.groupBy.order) {
        const items = groups.get(key);
        if (items.length === 0) continue;
        pdfSubHeading(doc, `${rt.groupBy.labels[key]} (${items.length})`);
        renderTable(items);
      }
    }

    pdfFooter(doc);
    doc.end();
    return bufferPromise;
  }

  function findPortInfo(devices, portId) {
    for (const d of devices) {
      const p = d.ports.find((p) => p.id === portId);
      if (p) return { device: d, port: p };
    }
    return null;
  }

  async function buildRackPdfBuffer(rackData, customerName) {
    const { rack, devices } = rackData;
    const connections = rackPatch.inNumberOrder(rackData.connections);
    const doc = pdfNewDoc();
    doc.stackBranding = await pdfBrandingFor(rack.customer_id);
    const bufferPromise = pdfToBuffer(doc);
    const checked = rackData.checkedAt ? ` · vor Ort geprüft am ${new Date(rackData.checkedAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })}` : "";
    const { rows: rooms } = await pool.query(`SELECT name, row_names FROM rack_rooms WHERE id = $1`, [rack.room_id]);
    const place = rooms.length ? ` · ${rooms[0].name}, ${rooms[0].row_names[rack.room_row - 1] || `Reihe ${rack.room_row}`}, Platz ${rack.room_pos}` : "";
    pdfHeaderBand(doc, `Schrank: ${rack.name}`, `${customerName} · ${rack.height_u} HE${place}${checked}`);
    const contentWidth = doc.page.width - PDF_MARGIN * 2;

    const shelfName = (id) => (devices.find((x) => x.id === id) || {}).name || "";
    pdfSectionHeading(doc, "Geräte");
    pdfTable(doc, {
      x: PDF_MARGIN,
      width: contentWidth,
      columns: [
        { label: "Position", weight: 0.7 },
        { label: "Name", weight: 1.6 },
        { label: "Typ", weight: 1 },
        { label: "Ports", weight: 0.9 },
      ],
      rows: devices.map((d) => ({
        cells: [
          // Tischgerät (2026-12-20): steht auf einem Fachboden statt eine HE zu belegen.
          d.shelf_id
            ? `${d.position_u} Boden, ${Math.round(d.shelf_x_mm || 0)} mm`
            : (d.height_u > 1 ? `${d.position_u}–${d.position_u + d.height_u - 1}` : String(d.position_u)) +
            (d.mount_side === "rear" ? " hinten" : ""),
          `${d.name}${d.shelf_id ? ` (auf Fachboden „${shelfName(d.shelf_id)}“)` : ""}${d.planned ? ` (nur geplant${d.plan_note ? `: ${d.plan_note}` : ""})` : ""}`,
          TYPE_WORDS[d.type] || d.type,
          String(d.port_count || 0) + (d.sfp_port_count ? ` + ${d.sfp_port_count} SFP` : ""),
        ],
      })),
    });

    // Reservierte und defekte Anschlüsse (2026-12-24): wer den Schrank übernimmt, soll sie kennen.
    const marked = devices.flatMap((d) => d.ports.filter((p) => p.mark).map((p) => ({ cells: [d.name, rackModel.portDisplay(p, d), p.mark, p.mark_note || ""] })));
    if (marked.length) {
      pdfSectionHeading(doc, "Reservierte und defekte Anschlüsse");
      pdfTable(doc, {
        x: PDF_MARGIN, width: contentWidth,
        columns: [{ label: "Gerät", weight: 1.4 }, { label: "Anschluss", weight: 0.9 }, { label: "Zustand", weight: 0.8 }, { label: "Wofür / warum", weight: 2 }],
        rows: marked,
      });
    }

    pdfSectionHeading(doc, "Verbindungen");
    // Kabel in einen anderen Schrank: das ferne Ende steht nicht in diesen Geräten, gehört aber genauso auf das Blatt.
    const far = await cableLog.describePorts(pool, connections.flatMap((c) => [c.port_a_id, c.port_b_id]).filter((id) => id && !findPortInfo(devices, id)));
    const endCell = (portId) => {
      const here = findPortInfo(devices, portId);
      if (here) return `${here.device.name} · ${rackModel.portDisplay(here.port, here.device)}`;
      const there = far.get(portId);
      return there ? `${there.device} · ${there.port} (${there.rack})` : "—";
    };
    const numbered = connections.some((c) => c.cable_no);
    const connRows = connections.map((c) => {
      const vlanInfo = c.trunk
        ? `Trunk · native ${c.vlan || "—"}${c.tagged_vlans ? " · getaggt " + c.tagged_vlans : ""}`
        : c.vlan
        ? `VLAN ${c.vlan}`
        : "";
      return {
        cells: [
          ...(numbered ? [c.cable_no] : []),
          endCell(c.port_a_id),
          c.port_b_id ? endCell(c.port_b_id) : `${rackPatch.outsideText(c)}, nicht im Schrank`,
          rackModel.PURPOSE_LABELS[rackModel.effectivePurpose(c)],
          vlanInfo,
          c.speed,
          [c.cable_type, c.cable_color ? rackPatch.colorLabel(c.cable_color) : "", rackCables.lengthText(c.length_cm)].filter(Boolean).join(", "),
          [c.planned ? "nur geplant" : "", c.note].filter(Boolean).join(" · "),
        ],
      };
    });
    pdfTable(doc, {
      x: PDF_MARGIN,
      width: contentWidth,
      columns: [
        ...(numbered ? [{ label: "Nr.", weight: 0.5 }] : []),
        { label: "Von", weight: 1.4 },
        { label: "Nach", weight: 1.4 },
        { label: "Zweck", weight: 0.9 },
        { label: "VLAN", weight: 1.3 },
        { label: "Geschw.", weight: 0.9 },
        { label: "Kabel", weight: 0.9 },
        { label: "Notiz", weight: 1.3 },
      ],
      rows: connRows,
    });

    pdfFooter(doc);
    doc.end();
    return bufferPromise;
  }

  // Räume: welcher Schrank steht wo. Schränke ohne Raum am Ende, sonst fehlten sie in der Übersicht.
  async function buildRoomsPdfBuffer(customerId, customerName, rooms) {
    const racks = await racksForCustomer(customerId);
    const doc = pdfNewDoc();
    doc.stackBranding = await pdfBrandingFor(customerId);
    const bufferPromise = pdfToBuffer(doc);
    pdfHeaderBand(doc, "Räume und Schränke", `${customerName} · ${rooms.length} ${rooms.length === 1 ? "Raum" : "Räume"}, ${racks.length} ${racks.length === 1 ? "Schrank" : "Schränke"}`);
    const table = (title, notes, list, rowName) => {
      pdfSectionHeading(doc, title);
      if (notes) pdfSubHeading(doc, notes);
      pdfTable(doc, {
        x: PDF_MARGIN, width: doc.page.width - PDF_MARGIN * 2,
        columns: [{ label: "Reihe", weight: 1 }, { label: "Platz", weight: 0.4 }, { label: "Schrank", weight: 2 }, { label: "Höhe", weight: 0.5 }, { label: "Belegt", weight: 0.6 }, { label: "Geräte", weight: 0.5 }],
        rows: list.map((r) => ({ cells: [rowName(r), r.room_pos || "—", r.name, `${r.height_u} HE`, `${r.used_u} HE`, r.device_count] })),
      });
    };
    for (const room of rooms) {
      const own = racks.filter((r) => r.room_id === room.id).sort((a, b) => a.room_row - b.room_row || a.room_pos - b.room_pos);
      table(room.name, room.notes, own, (r) => room.row_names[r.room_row - 1] || `Reihe ${r.room_row}`);
    }
    const free = racks.filter((r) => !r.room_id);
    if (free.length) table("Ohne Raum", "", free, () => "—");
    pdfFooter(doc);
    doc.end();
    return bufferPromise;
  }

  function sanitizeExportFilename(name) {
    return String(name || "Export").replace(/[^a-zA-Z0-9äöüÄÖÜß _-]/g, "_").trim() || "Export";
  }

  app.get("/api/customers/:id/export-all", rateLimit.perUser(3, "export", currentUser), async (req, res) => {
    if (!requirePermission(req, res, "doku.export")) return;
    const customerRes = await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [req.params.id]);
    if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const customer = customerRes.rows[0];
    const racksRes = await pool.query(`SELECT id, name FROM racks WHERE customer_id = $1 ORDER BY name`, [req.params.id]);

    try {
      const itDokuBuffer = await buildItDokuPdfBuffer(req, customer.id, customer.name);
      const rackBuffers = [];
      for (const r of racksRes.rows) {
        const data = await getRackFullData(r.id);
        if (data) rackBuffers.push({ name: r.name, buffer: await buildRackPdfBuffer(data, customer.name) });
      }

      // Gebäudeverkabelung (2026-12-21): Dosenliste als CSV, nur wenn es Dosen gibt.
      const outletRes = await pool.query(
        `SELECT o.label, o.room, COALESCE(l.name, '') AS location_name, d.name AS device_name, p.port_number, r.name AS rack_name, o.note
           FROM patch_outlets o JOIN ports p ON p.id = o.port_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
           LEFT JOIN locations l ON l.id = o.location_id
          WHERE o.customer_id = $1 AND o.peer_port_id IS NULL ORDER BY o.label`,
        [customer.id]
      );
      const outletCsv = outletRes.rows.length
        ? rackPatch.csvText([["Dose", "Raum/Ort", "Standort", "Patchfeld", "Port", "Schrank", "Notiz"], ...outletRes.rows.map((o) => [o.label, o.room, o.location_name, o.device_name, o.port_number, o.rack_name, o.note])])
        : null;
      const cables = await connectionsForCustomer(customer.id);
      const rooms = await roomsForCustomer(customer.id);
      const roomsPdf = rooms.length ? await buildRoomsPdfBuffer(customer.id, customer.name, rooms) : null;

      res.attachment(`${sanitizeExportFilename(customer.name)} - Export.zip`);
      const archive = archiver("zip");
      archive.on("error", (err) => {
        console.error("export-all zip error", err);
        if (!res.headersSent) res.status(500).end();
      });
      archive.pipe(res);
      archive.append(itDokuBuffer, { name: "IT-Dokumentation.pdf" });
      for (const rb of rackBuffers) {
        archive.append(rb.buffer, { name: `Schrank - ${sanitizeExportFilename(rb.name)}.pdf` });
      }
      if (roomsPdf) archive.append(roomsPdf, { name: "Räume und Schränke.pdf" });
      if (cables.length) archive.append(rackPatch.cableListCsv(cables), { name: "Kabelliste.csv" });
      if (outletCsv) archive.append(outletCsv, { name: "Dosenliste.csv" });
      await archive.finalize();
      // Logged after finalize() (which just means the ZIP was fully handed to the response stream,
      // not that the browser finished saving it) rather than before building it — an audit entry
      // for an export that then failed mid-build would be misleading. This pulls every credential
      // on file for the customer into one downloadable file, worth its own trail entry distinct
      // from a plain read, same reasoning as every create/update/delete already being logged here.
      await logAudit(pool, {
        customerId: customer.id,
        customerName: customer.name,
        entityType: "customer",
        entityName: customer.name,
        action: "exported",
        // „mit Passwörtern" (Paket doku-passwort): der Export ist der einzige Weg, auf dem alle
        // Passwörter eines Kunden auf einmal herauskommen — er braucht doku.export (permission-gates)
        // und zeigt Klartext nur mit doku.secrets; der Verlauf sagt, welcher der beiden Fälle es war.
        detail: `${getPermissions(req).canViewSecrets ? "Export mit Passwörtern" : "Export ohne Passwörter"}: Alles exportieren (IT-Dokumentation + ${rackBuffers.length} Schrank-PDF${rackBuffers.length === 1 ? "" : "s"})`,
        actor: currentUser(req),
      });
    } catch (err) {
      console.error("export-all error", err);
      if (!res.headersSent) res.status(500).json({ error: "Export fehlgeschlagen" });
    }
  });


  return { PDF_ACCENT, PDF_ACCENT_LIGHT, PDF_BORDER, PDF_MARGIN, PDF_MUTED, PDF_TEXT, buildItDokuPdfBuffer,
    buildRackPdfBuffer, pdfBrandingFor, pdfFooter, pdfHeaderBand, pdfNewDoc, pdfSectionHeading, pdfTable,
    pdfToBuffer };
};
