// Geräte-Vorlagen, Verbindungstabelle, IT-Dokumentation, Kopf-Aktionen der Kundenseite
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app-racks.js geladen — Reihenfolge nicht ändern.

// --- Geräte-Vorlagen ---
async function renderTemplates() {
  setHeaderPath("Geräte-Vorlagen");
  view.innerHTML = loadingHtml("Lädt Geräte-Vorlagen …");
  const { templates } = await api("/api/device-templates");
  view.innerHTML = `
    ${dokuSettingsHead("vorlagen", { introHtml: `Wiederverwendbare Hardware-Presets, damit das Hinzufügen eines Geräts im Schrank nur ein Klick ist. Gängige Geräte liegen fertig in der Bibliothek.`, actions: `${meState.canWrite ? `<button type="button" class="btn btn-secondary" id="library-template-btn">Aus Bibliothek …</button>` : ""}<button type="button" class="btn btn-primary" id="new-template-btn">${PLUS_ICON} Vorlage anlegen</button>`, })}
    <div class="list">
      ${
        templates.length === 0
          ? `<div class="empty-state"><h2>Noch keine Vorlagen</h2><p>Lege oben eine Vorlage für ein Gerät an, das du oft einbaust (zum Beispiel einen Switch mit 24 Ports). Beim Einbau im Schrank wählst du sie dann mit einem Klick.</p></div>`
          : templates
              .map(
                (t) => `
        <div class="list-row" data-row-menu="doku-template" data-id="${t.id}" data-name="${escapeHtml(t.name)}">
          <div>
            <div class="name">${escapeHtml(t.name)}</div>
            <div class="meta">${TYPE_LABELS[t.type] || t.type} · ${t.height_u} HE · ${t.port_count} Ports${
                  t.sfp_port_count ? " + " + t.sfp_port_count + " SFP" : ""
                }${t.poe ? " · PoE" : ""}${t.library_model && window.dokuRackLibrary.findModel(t.library_model) ? " · aus der Bibliothek" : ""}</div>
          </div>
          <div class="actions">${window.stackRowMenu.buttonHtml(`Aktionen für ${t.name}`)}</div>
        </div>
      `
              )
              .join("")
      }
    </div>
  `;
  window.stackRowMenu.define("doku-template", (row) => [
    {
      label: "Löschen",
      danger: true,
      run: async () => {
        if (!await stackDialog.confirm(`Vorlage „${row.dataset.name}“ wirklich löschen?`, { title: "Vorlage löschen", confirmLabel: "Löschen" })) return;
        try {
          await api(`/api/device-templates/${row.dataset.id}`, { method: "DELETE" });
          renderTemplates();
        } catch (err) {
          stackDialog.error(err.message || "Löschen fehlgeschlagen.");
        }
      },
    },
  ]);
  document.getElementById("library-template-btn")?.addEventListener("click", () => {
    openRackLibraryPicker(templates, { onChange: renderTemplates });
  });
  document.getElementById("new-template-btn").addEventListener("click", () => {
    openDialog(`
      <h2>Neue Vorlage</h2>
      <form id="template-form">
        <label for="t-name">Name</label>
        <input id="t-name" name="name" type="text" required autofocus placeholder="z.B. Switch 48-Port PoE">
        <label for="t-type">Typ</label>
        <select id="t-type" name="type">${typeOptions("switch")}</select>
        <label for="t-height">Höhe (HE)</label>
        <input id="t-height" name="height_u" type="number" min="1" max="20" value="1" required>
        <fieldset id="t-ports-fieldset" class="fieldset-plain">
          <label for="t-ports">Anzahl Ports (RJ45)</label>
          <input id="t-ports" name="port_count" type="number" min="0" max="96" value="48" required>
          <label for="t-sfp">Anzahl SFP/SFP+ Ports</label>
          <input id="t-sfp" name="sfp_port_count" type="number" min="0" max="64" value="4" required>
          <div class="checkbox-row">
            <input id="t-poe" name="poe" type="checkbox">
            <label for="t-poe">PoE</label>
          </div>
        </fieldset>
        <div id="t-error" class="form-error field-error"></div>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="t-cancel">Abbrechen</button>
          <button type="submit" class="btn btn-primary">Anlegen</button>
        </div>
      </form>
    `);
    const typeSelect = document.getElementById("t-type");
    const portsFieldset = document.getElementById("t-ports-fieldset");
    const heightInput = document.getElementById("t-height");
    let heightManuallyEdited = false;
    heightInput.addEventListener("input", () => {
      heightManuallyEdited = true;
    });
    typeSelect.addEventListener("change", () => {
      togglePortlessFields(typeSelect, portsFieldset);
      if (!heightManuallyEdited) heightInput.value = TYPE_DEFAULT_HEIGHT[typeSelect.value] || 1;
    });
    togglePortlessFields(typeSelect, portsFieldset);

    document.getElementById("t-cancel").addEventListener("click", closeDialog);
    document.getElementById("template-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const portless = PORTLESS_TYPES.includes(typeSelect.value);
      try {
        await api("/api/device-templates", {
          method: "POST",
          body: JSON.stringify({
            name: fd.get("name"),
            type: fd.get("type"),
            height_u: fd.get("height_u"),
            port_count: portless ? 0 : fd.get("port_count"),
            sfp_port_count: portless ? 0 : fd.get("sfp_port_count"),
            poe: fd.get("poe") === "on",
          }),
        });
        closeDialog();
        renderTemplates();
      } catch (err) {
        stackDialog.fieldError(errorScope(document.getElementById("t-error")), err.message);
      }
    });
  });
}

// --- Verbindungs-Tabelle ---
// IT-Doku › Netzwerk (Task 4, Navigations-Umbau Welle 1, 2026-09-28): eingebettet als Abschnitt
// statt eigener Seite (`opts.embedded`) — Kopf, Krümel und Werkzeuge-Menü kommen dann vom Rahmen
// der IT-Dokumentation, nur die Tabelle selbst zeichnet hierher. Die eigene Seite (`#/verbindungen`
// existiert nicht mehr, legacyRedirect leitet um) bleibt als Funktion für den eingebetteten Fall.
// Verbindungen: nur noch als Abschnitt in IT-Doku › Netzwerk (Review Welle 2 M12: die eigene Seite
// mit Kopf hatte keinen Aufrufer mehr).
async function renderConnections(customerId, opts = {}) {
  const container = opts.container || view;
  const [{ customer }, { connections }] = await Promise.all([
    api(`/api/customers/${customerId}`),
    api(`/api/customers/${customerId}/connections`),
  ]);
  container.innerHTML = `
    <div class="cluster no-print mb-2">
      <button type="button" class="btn btn-ghost btn-sm" id="conn-csv-btn">CSV herunterladen</button>
      <button type="button" class="btn btn-ghost btn-sm" id="conn-print-btn">Drucken</button>
    </div>
    <label class="sr-only" for="conn-search">Kabelliste durchsuchen</label>
    <input id="conn-search" class="page-search-input no-print" type="text" placeholder="Suche nach Schrank, Gerät, Notiz …">
    <div class="print-only-head">${escapeHtml(customer.name)} · Kabelliste · Stand ${new Date().toLocaleDateString(
    "de-DE"
  )}</div>
    ${
      connections.length === 0
        ? `<p class="muted">Noch keine Verbindungen dokumentiert.</p>`
        : `<div class="table-wrap"><table class="data-table" id="data-table">
      <thead><tr>
        <th>Schrank A</th><th>Gerät A</th><th>Port A</th><th>Beschriftung A</th>
        <th>Schrank B</th><th>Gerät B</th><th>Port B</th><th>Beschriftung B</th>
        <th>VLAN</th><th>Geschw.</th><th>Kabel</th><th>Notiz</th>
      </tr></thead>
      <tbody>
        ${connections
          .map(
            (c) => `
          <tr>
            <td>${escapeHtml(c.rack_a_name)}</td>
            <td>${escapeHtml(c.device_a_name)}</td>
            <td class="mono">${escapeHtml(connPortText(c, "a"))}</td>
            <td>${escapeHtml(c.port_a_label || "")}</td>
            <td>${escapeHtml(c.rack_b_name)}</td>
            <td>${escapeHtml(c.device_b_name)}</td>
            <td class="mono">${escapeHtml(connPortText(c, "b"))}</td>
            <td>${escapeHtml(c.port_b_label || "")}</td>
            <td>${
              c.trunk
                ? `<span class="vlan-tag">Trunk ${c.vlan || "—"}</span>${
                    c.tagged_vlans ? `<div class="mt-1 meta">getaggt: ${escapeHtml(c.tagged_vlans)}</div>` : ""
                  }`
                : c.vlan
                ? `<span class="vlan-tag">${c.vlan}</span>`
                : ""
            }</td>
            <td>${escapeHtml(c.speed || "")}</td>
            <td>${escapeHtml(c.cable_type || "")}</td>
            <td>${escapeHtml(c.note || "")}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table></div>`
    }
  `;
  const search = document.getElementById("conn-search");
  const table = document.getElementById("data-table");
  const csvBtn = document.getElementById("conn-csv-btn");
  // Die Suche blendet Zeilen aus (display:none), und genau die fehlen dann auch auf dem Papier.
  // Die CSV nimmt deshalb dieselben Zeilen: zwei Knöpfe nebeneinander dürfen nicht zwei
  // verschiedene Datenmengen liefern. Solange gefiltert wird, sagt der Knopf das dazu.
  function visibleConnections() {
    if (!table) return connections;
    const rows = Array.from(table.querySelectorAll("tbody tr"));
    return connections.filter((c, i) => rows[i] && rows[i].style.display !== "none");
  }
  if (search && table) {
    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      table.querySelectorAll("tbody tr").forEach((tr) => {
        tr.style.display = tr.textContent.toLowerCase().includes(q) ? "" : "none";
      });
      csvBtn.textContent = q ? "CSV (gefilterte Zeilen)" : "CSV herunterladen";
    });
  }
  // CSV aus den schon geladenen Zeilen, Druck über das Druck-CSS der Tabelle (Spec §5.6).
  csvBtn.addEventListener("click", () => {
    downloadConnectionsCsv(customer.name, visibleConnections());
  });
  document.getElementById("conn-print-btn").addEventListener("click", () => window.print());
}

// --- Kunden-IT-Dokumentation ---
// Fields with an "options" array render as a <select> (see renderNetworkOverviewSection) instead
// of a plain text input — the admin picks from the customer's real short list instead of retyping
// free text that then never matches itself between customers. "linkField" pairs a field with a
// second URL column (see safeUrl in server.js) rendered as a "Link öffnen" input beside it.
const NETWORK_OVERVIEW_LAYOUT = [
  { name: "oeffentliche_ip", label: "Öffentliche IP", group: "network" },
  { name: "ip_adressbereich", label: "IP-Adressbereich", group: "network" },
  { name: "dhcp_bereich", label: "DHCP-Bereich", group: "network" },
  { name: "dns", label: "DNS", group: "network" },
  { name: "gateway", label: "Gateway", group: "network" },
  { name: "domaene", label: "Domäne", group: "domain" },
  { name: "domaenen_admin", label: "Domänen-Admin", group: "domain" },
  { name: "domaenen_admin_passwort", label: "Domänen-Admin-Passwort", sensitive: true, group: "domain" },
  { name: "telefonanlage", label: "Telefonanlage", group: "systems", options: ["", "Mitel", "3CX"], linkField: "telefonanlage_link" },
  { name: "mailsystem", label: "Mailsystem", group: "systems", options: ["", "Exchange on prem", "Online Exchange", "POP/IMAP"] },
  { name: "azure_connect", label: "Azure Connect", group: "systems", options: ["", "Ja", "Nein"] },
  { name: "backup", label: "Backup", group: "systems" },
  { name: "managed_service", label: "Managed Service", group: "systems", options: ["", "Level 1", "Level 2", "Level 3"] },
  { name: "cloud_bundle", label: "Cloud-Bundle", group: "systems" },
];

const NETWORK_OVERVIEW_GROUPS = [
  { key: "network", label: "Netzwerk" },
  { key: "domain", label: "Domäne" },
  { key: "systems", label: "Systeme & Dienste" },
];

// Not in RECORD_TYPES (that array drives the IT-Dokumentation tab bar/print export automatically)
// — VLANs moved to their own page, reached via a button on the Schränke page instead of a Doku
// tab (2026-09-15), but still uses the same generic renderRecordListSection/openRecordDialog
// machinery every other record type uses, used by the VLAN fold of IT-Doku › Netzwerk.
const VLAN_RECORD_TYPE = {
  key: "vlans",
  tabLabel: "VLANs",
  entityLabel: "VLAN",
  nameField: "vlan_id",
  fields: [
    { name: "vlan_id", label: "VLAN-ID", type: "number" },
    { name: "name", label: "Name / Zweck" },
    { name: "bemerkung", label: "Bemerkung", clamp: true },
  ],
};

// Kategorie eines Zugangs (Migration 021). Die gespeicherten Werte sind englisch/klein — die
// Beschriftung daneben ist das, was auf dem Bildschirm steht, in der Spalte wie im Filter wie im
// Dialog. Reihenfolge ist die des Auswahlfelds.
const ACCESS_KATEGORIE_OPTIONS = [
  { value: "provider", label: "Provider" },
  { value: "anwendung", label: "Anwendung" },
  { value: "portal", label: "Portal" },
  { value: "sonstiges", label: "Sonstiges" },
];
const ACCESS_KATEGORIE_LABELS = Object.fromEntries(ACCESS_KATEGORIE_OPTIONS.map((o) => [o.value, o.label]));

const RECORD_TYPES = [
  {
    key: "general-devices",
    tabLabel: "Geräte",
    entityLabel: "Gerät",
    nameField: "name",
    // Entity type in tag_assignments (see server.js) — presence of this key is what switches on the
    // whole tag UI for a record type: badge column, filter chips, tag field in the dialog, bulk tagging.
    taggable: "general_device",
    // Chip filters above the list, in addition to the free-text search. "field" is filtered against
    // the row's own stored value; "tags" against the row's tag list.
    chipFilters: [
      { key: "geraetetyp", kind: "field", field: "geraetetyp", label: "Gerätetyp" },
      { key: "location", kind: "location", field: "location_id", label: "Standort" },
      { key: "tags", kind: "tags", label: "Tags" },
    ],
    // Grouped in the add/edit dialog (see openRecordDialog) — 10 flat fields in one modal read as
    // an undifferentiated wall of inputs, same reasoning as NETWORK_OVERVIEW_LAYOUT's groups.
    fieldGroups: [
      { key: "identity", label: "Identität" },
      { key: "access", label: "Zugang" },
      { key: "system", label: "System & Notizen" },
    ],
    fields: [
      { name: "name", label: "Name", group: "identity" },
      { name: "ip_adresse", label: "IP-Adresse", group: "identity" },
      { name: "geraetetyp", label: "Gerätetyp", group: "identity" },
      // The real Standort (2026-09-15): a dropdown of the customer's Standorte, which is what the
      // Kunden-Dashboard counts by. The free-text field below it keeps whatever an import wrote
      // (RMM exports carry their own Standort string) as provenance, in the "⋯" popover — same
      // structured-link-plus-raw-original split as Benutzer' "Gerät" vs "Server/Gerät".
      { name: "location_id", label: "Standort", type: "location-select", group: "identity" },
      { name: "mac_adresse", label: "MAC-Adresse", group: "identity", compact: true },
      { name: "standort", label: "Standort (Freitext, aus Import)", group: "access", compact: true },
      { name: "username", label: "Benutzername", group: "access" },
      { name: "passwort", label: "Passwort", sensitive: true, group: "access" },
      { name: "os", label: "Betriebssystem", clamp: true, group: "system", compact: true },
      // Geräteakte (Paket T2, 2026-09-24): Migration 032. Kein "expires"/Ablauf-Digest — die
      // Geräteakte und ihre Liste werten die Spalte selbst aus (device-file-ui.js), ein
      // zusätzlicher Fristen-Eintrag dafür wäre ein zweites System für dieselbe Frage.
      { name: "warranty_until", label: "Garantie bis", type: "date", group: "system", compact: true },
      // Hardwarealter (Paket rl-suche-bericht, Migration 073): neben der Garantie; das Alter rechnet die Geräteliste, nie geschätzt.
      { name: "anschaffungsdatum", label: "Anschaffungsdatum", type: "date", group: "system", compact: true },
      { name: "bemerkungen", label: "Bemerkungen", clamp: true, group: "system", compact: true },
      { name: "linked_device_id", label: "Verknüpftes Rack-Gerät", type: "device-select", group: "system", compact: true },
    ],
  },
  {
    key: "users",
    tabLabel: "Benutzer",
    entityLabel: "Benutzer",
    nameField: "benutzer",
    // Es gibt genau EIN Gerätefeld: die Auswahl. Der Freitext daneben ("Gerät" aus dem Import) war
    // zweimal dasselbe in den Augen jedes Betrachters und wurde zuverlässig für einen Fehler
    // gehalten — er ist jetzt `hidden`: die Spalte, die "⋯"-Übersicht und der Dialog kennen ihn
    // nicht mehr. In der Datenbank bleibt er stehen und wird von den Importen weiter befüllt, weil
    // die automatische Verknüpfung (autoLinkGeneralDevice) genau diesen Text braucht, um ein
    // importiertes "PC-Buero1" dem dokumentierten Gerät zuzuordnen.
    // Tags seit Runde 3 (Spec §4.2): derselbe entity_type wie in TAGGABLE_TYPES (server.js), damit
    // Spalte, Filter-Chip, Dialogfeld und Sammel-Vergabe automatisch dieselben sind wie bei Geräten.
    taggable: "it_user",
    chipFilters: [{ key: "tags", kind: "tags", label: "Tags" }],
    fields: [
      { name: "benutzer", label: "Benutzer" },
      { name: "passwort", label: "Passwort", sensitive: true },
      { name: "email", label: "E-Mail", compact: true },
      { name: "geraet", label: "Gerät (Freitext, aus Import)", hidden: true },
      { name: "sonstiges", label: "Sonstiges", clamp: true, compact: true },
      { name: "linked_general_device_id", label: "Gerät", type: "general-device-select" },
    ],
  },
  {
    key: "access-credentials",
    // Seit Runde 3 (Migration 021) ist das der EINE Ort für alles, wofür es Zugangsdaten gibt —
    // der frühere Reiter „Provider" ist darin aufgegangen und steckt jetzt in der Kategorie.
    tabLabel: "Zugänge",
    entityLabel: "Zugang",
    nameField: "anwendung",
    // Tags seit Runde 3 (Spec §4.2), siehe Benutzer oben.
    taggable: "access_credential",
    chipFilters: [
      { key: "kategorie", kind: "field", field: "kategorie", label: "Kategorie", labels: ACCESS_KATEGORIE_LABELS },
      { key: "tags", kind: "tags", label: "Tags" },
    ],
    fields: [
      { name: "anwendung", label: "Anwendung" },
      {
        name: "kategorie",
        label: "Kategorie",
        type: "select",
        options: ACCESS_KATEGORIE_OPTIONS,
        // Die Datenbank hat denselben Standardwert (CHECK-Bedingung in 021) — hier steht er, damit
        // ein neuer Eintrag schon im Dialog auf „Anwendung" steht statt auf einem leeren Feld.
        default: "anwendung",
      },
      // `link`: in der Liste ein klickbarer Link (neuer Tab), s. externalLinkHtml.
      { name: "portal", label: "Portal / URL", link: true },
      { name: "benutzer", label: "Benutzer" },
      { name: "passwort", label: "Passwort", sensitive: true },
      { name: "kundennummer", label: "Kundennummer", compact: true },
      // Erneuerungs-Erinnerung (2026-09-21): server.js setzt last_rotated_at automatisch, sobald
      // dieses Speichern ein neues Passwort enthält — GET /api/ablauf sammelt die Fälligkeit
      // (letzte Rotation bzw. Anlage + dieses Intervall) für #/fristen ein.
      { name: "rotation_interval_days", label: "Erneuerung alle n Tage", type: "number", compact: true },
      { name: "bemerkung", label: "Bemerkung", clamp: true },
    ],
  },
  {
    key: "licenses",
    tabLabel: "Lizenzen",
    // Der Reiter heißt „Lizenzen & Verträge", weil unter der Lizenztabelle der Abschnitt
    // „Verträge & Dienste" (die Assets) steht. Überall sonst — Suchfeld, Leerzustand, Druckansicht
    // — bleibt es bei „Lizenzen": dort geht es nur um diese eine Tabelle.
    navLabel: "Lizenzen & Verträge",
    entityLabel: "Lizenz",
    nameField: "produkt",
    taggable: "license",
    chipFilters: [{ key: "tags", kind: "tags", label: "Tags" }],
    fields: [
      { name: "produkt", label: "Produkt" },
      { name: "lizenz", label: "Lizenz / Key" },
      { name: "ablaufdatum", label: "Läuft ab am", type: "date" },
      { name: "sonstiges", label: "Sonstiges" },
      { name: "installiert_auf", label: "Installiert auf" },
      { name: "bemerkung_user_passwort", label: "Bemerkung (Benutzer/Passwort)", sensitive: true },
    ],
  },
];

// Freitext aus „Portal / URL" als Link: „portal.azure.com" wird zu https://portal.azure.com.
// Nur http(s) — alles andere (Leerzeichen, Notizen, javascript:) bleibt reiner Text.
function externalHref(value) {
  const v = String(value || "").trim();
  if (!v || /\s/.test(v)) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v.replace(/^\/+/, "")}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    if (!u.hostname.includes(".") && u.hostname !== "localhost" && !/^\[/.test(u.hostname)) return "";
    return u.href;
  } catch {
    return "";
  }
}
function externalLinkHtml(value) {
  const href = externalHref(value);
  const text = escapeHtml(value || "");
  return href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(href)}">${text}</a>` : text;
}

function formatDateDe(dateStr) {
  if (!dateStr) return "";
  // Gemeinsamer Formatierer: TT.MM.JJJJ mit führender Null (nicht „5.11.2026“).
  return window.stackFormat.date(dateStr);
}

// Same day-based severity coloring convention lookup.emha.app uses for SSL-Zertifikat expiry.
function expiryClass(dateStr) {
  if (!dateStr) return "";
  const days = Math.round((new Date(dateStr).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  if (days <= 14) return "st-text st-crit";
  if (days <= 30) return "st-text st-warn";
  return "";
}

// Keyword match against the same --type-* identity colors the rack/Patchfeld view already uses
// per device type — extends that color language to the flat Geräte-list table (free-text
// Gerätetyp field, not the rack's fixed enum, so this is a best-effort keyword guess purely for
// the color dot, never used to change or validate the stored value).
function deviceTypeColorVar(typeText) {
  const t = (typeText || "").toLowerCase();
  if (!t) return "";
  if (t.includes("firewall")) return "--type-firewall";
  if (t.includes("switch")) return "--type-switch";
  if (t.includes("router")) return "--type-router";
  if (t.includes("usv")) return "--type-ups";
  if (t.includes("patchfeld") || t.includes("patch panel")) return "--type-patchpanel";
  if (t.includes("server")) return "--type-server";
  return "--type-other";
}

let itDokuActiveTab = "network-overview";
// Which Standort's Netzwerkübersicht is showing — only meaningful while itDokuActiveTab is
// "network-overview" (every other tab's data is still customer-wide, see the Standorte plan).
// Reset in renderItDoku on every navigation to the page, from the ?location= query param or the
// customer's first location.
let itDokuActiveLocationId = null;
// `?open=<id>` aus einem Suchtreffer oder einer Verknüpfung: nach dem Zeichnen der Liste geht der
// Bearbeiten-Dialog genau dieses Datensatzes auf. Ebenfalls einmalig.
let itDokuOpenRecordId = null;

// Alte Reiterschlüssel auf die heutigen. Ein Lesezeichen, ein Suchergebnis und jede gespeicherte
// URL aus der Zeit davor sollen weiter dort landen, wo der Inhalt heute steht — siehe Spec §4.1.
// `netzwerk`/`dokumente` kommen seit dem Navigations-Umbau (Task 1, nav-map.js legacyRedirect) von
// den alten Adressen `/vlans`, `/verbindungen`, `/netzwerkplan`, `/dokumente` dazu. `assets` zeigte
// vor Task 4 auf den Lizenzen-Reiter (Migration 021 hatte Assets dort untergebracht) — jetzt gibt es
// wieder einen eigenen Reiter, der Alias entfällt.
// Review M4: auch die deutschen Schlüssel aus dokuNav.IT_DOKU_SECTIONS (standorte/benutzer/zugaenge/lizenzen).
// Zugänge (providers, zugaenge, access-credentials) sind seit Design-Welle 5 ein eigener Kundenreiter (nav-map.js leitet um).
const IT_DOKU_TAB_ALIASES = { notes: "documents", netzwerk: "network-overview", dokumente: "documents", standorte: "racks", benutzer: "users", lizenzen: "licenses" };
// Task 4 (Navigations-Umbau Welle 1, 2026-09-28): Microsoft 365 und Assets waren Unterabschnitte
// von Benutzer bzw. Lizenzen (Migration 021) — jetzt eigene Reiter (dieselben Bausteine,
// window.dokuM365.mountUsers/mountLicenses bzw. renderAssetsSection, nur an einem eigenen Ort).
function itDokuTabKeys() {
  // D2 (Abschluss-Fixrunde): „general-devices" gehört zu Kunde › Geräte (eine Liste mit Anlegen, Import und Sammelaktionen), nicht mehr hierher.
  return ["network-overview", ...RECORD_TYPES.map((rt) => rt.key).filter((k) => k !== "general-devices" && k !== "access-credentials"), "m365", "assets", "documents", "racks"];
}

async function renderItDoku(customerId, initialTab, initialLocationId, initialOpenId, initialGeraet, initialFilter) {
  view.innerHTML = loadingHtml("Lädt IT-Dokumentation …");
  const { customer, locations } = await api(`/api/customers/${customerId}`);
  // Only overrides the (otherwise sticky-across-visits) active tab when a specific one was asked
  // for — e.g. a search result landing straight on "Zugänge" instead of Netzwerk-Übersicht.
  const wantedTab = IT_DOKU_TAB_ALIASES[initialTab] || initialTab;
  if (wantedTab && itDokuTabKeys().includes(wantedTab)) {
    itDokuActiveTab = wantedTab;
    // Fix-Runde 1 (I6): `open=plan|conn|vlan` (aus legacyRedirect, altes /netzwerkplan,
    // /verbindungen, /vlans) meint im Netzwerk-Reiter einen aufzuklappenden Abschnitt, nirgends
    // sonst einen Datensatz — die beiden Bedeutungen von `open` überschneiden sich nie: der
    // Netzwerk-Reiter kennt keine RECORD_TYPES-Liste, die itDokuOpenRecordId läse.
    // Microsoft 365: `filter=ohne-mfa` zeigt nur die Konten ohne MFA (m365-ui.js); ohne Angabe gilt wieder „Alle".
    if (wantedTab === "m365" && window.dokuM365) window.dokuM365.presetFilter(customerId, initialFilter || "alle");
    if (wantedTab === "network-overview" && ["plan", "conn", "vlan"].includes(initialOpenId)) {
      itDokuFocusNetzFold = initialOpenId;
      itDokuFocusGeraet = initialGeraet || null;
      itDokuOpenRecordId = null;
    } else {
      itDokuOpenRecordId = initialOpenId || null;
      itDokuFocusNetzFold = null;
      itDokuFocusGeraet = null;
    }
  }
  const wantedLocationId = initialLocationId ? Number(initialLocationId) : null;
  if (wantedLocationId && locations.some((l) => l.id === wantedLocationId)) {
    itDokuActiveLocationId = wantedLocationId;
  } else if (!itDokuActiveLocationId || !locations.some((l) => l.id === itDokuActiveLocationId)) {
    itDokuActiveLocationId = locations[0]?.id || null;
  }
  setHeaderPath([customer.name, `#/kunden/${customerId}/it-doku`]);
  setShellCustomer(customer);
  // Kundenseite (Übersicht-Runde 2026-09-22): Brotkrume „Kunden / <Name>", H1 = Kundenname, rechts
  // EINE kontextabhängige Hauptaktion (setzt der gerade offene Reiter, siehe setItDokuTabActions)
  // und EIN Mehr-Menü. Vorher standen hier sechs Einzelknöpfe (Schränke, Verbindungen, Verlauf,
  // Fristen, Drucken, Werkzeuge) — die Schränke sind jetzt ein Reiter, der Rest steht im Menü.
  view.innerHTML = `
    ${customerSlotHtml({ title: customer.name, cls: "no-print", actions: `<span id="itdoku-primary"></span>
        ${toolsMenuHtml(
          // Re-Review N2 (Welle 2): nur noch, was die IT-Doku selbst kann. Kundenweites (Bearbeiten,
          // Standort anlegen, Importieren, Alles exportieren, Notfallblatt, Module, Verlauf,
          // Löschen) steht einmal im Kundenkopf; Verbindungen/Netzwerkplan sind Abschnitte im
          // Reiter Netzwerk. Der Rahmen sortiert diese Einträge in das eine Menü des Kopfs ein.
          [
            { label: "Fristen dieses Kunden", href: `#/fristen?tage=90&kunde=${customerId}` },
            { label: "IP-Plan", id: "itdoku-ipplan-btn" },
            { label: "Checklisten (On-/Offboarding)", id: "itdoku-checklists-btn" },
            { label: "Drucken / Exportieren", id: "itdoku-print-btn" },
            { label: "Papierkorb", id: "itdoku-trash-btn" },
          ],
          { id: "itdoku-tools", slotId: "itdoku-tab-menu" }
        )}`, })}
    <div class="tabs no-print" id="itdoku-tabs" role="tablist" aria-label="Bereiche der Kundendokumentation"></div>
    <div class="no-print" id="itdoku-fristen"></div>
    <div class="no-print" id="itdoku-location-bar"></div>
    <div class="no-print" id="itdoku-content" role="tabpanel" aria-labelledby="itdoku-tab-${escapeHtml(itDokuActiveTab)}"></div>
    <div id="itdoku-print-area"></div>
  `;
  document.getElementById("itdoku-print-btn").addEventListener("click", () => printItDoku(customerId, customer.name, locations));
  wireToolsMenu("itdoku-tools");
  wireItDokuTrashMenu(customerId, locations);
  wireItDokuMoreMenu(customerId, customer, locations);
  // Die Fristen-Leiste lädt ihre eigene Zahl nach und darf dabei scheitern, ohne die Seite
  // mitzunehmen — sie ist ein Hinweis, keine Voraussetzung (fristen-ui.js).
  mountFristenBar(document.getElementById("itdoku-fristen"), customerId);
  drawItDoku(customerId, locations);
}

// Kunde › Zugänge (Design-Welle 5, DK-09): die Zugangsliste als eigener Kundenreiter nach Geräte, nicht mehr als vierte Ebene
// unter IT-Doku. Dieselbe Liste (renderRecordListSection) mit denselben Aktionsplätzen wie im IT-Doku-Rahmen; der Kundenkopf
// rettet Hauptaktion und Menü von hier in seinen eigenen Kopf. ?open=<id> öffnet einen Zugang (Suche, Verknüpfungen).
async function renderCustomerAccess(customerId, openId) {
  view.innerHTML = loadingHtml("Lädt Zugänge …");
  const { customer } = await api(`/api/customers/${customerId}`);
  setHeaderPath([customer.name, `#/kunden/${customerId}`], "Zugänge");
  setShellCustomer(customer);
  itDokuOpenRecordId = openId || null;
  view.innerHTML = `
    ${customerSlotHtml({ title: "Zugänge", cls: "no-print", actions: `<span id="itdoku-primary"></span>
        ${toolsMenuHtml([{ label: "Papierkorb", id: "itdoku-trash-btn" }], { id: "itdoku-tools", slotId: "itdoku-tab-menu" })}` })}
    <div class="no-print" id="itdoku-content"></div>`;
  wireToolsMenu("itdoku-tools");
  const draw = () => {
    setItDokuTabActions(null);
    const content = document.getElementById("itdoku-content");
    content.innerHTML = loadingTextHtml();
    renderRecordListSection(content, customerId, RECORD_TYPES.find((r) => r.key === "access-credentials"), takeItDokuOpenId());
  };
  wireItDokuTrashMenu(customerId, [], draw);
  draw();
}

// „Papierkorb (n)" im Werkzeuge-Menü (Spec §4.2). Die Zahl wird beim Aufbau der Seite einmal geholt
// und danach bei JEDEM Öffnen des Menüs erneut: zwischendurch wird gelöscht und wiederhergestellt,
// ohne dass die Kopfzeile neu gezeichnet würde — eine nur einmal geholte Zahl wäre nach dem ersten
// Löschen falsch. Scheitert die Abfrage, bleibt schlicht „Papierkorb" stehen; der Eintrag selbst
// funktioniert weiter (der Dialog sagt dann selbst, was los ist).
function wireItDokuTrashMenu(customerId, locations, redraw) {
  const entry = document.getElementById("itdoku-trash-btn");
  if (!entry) return;
  async function refreshCount() {
    try {
      const n = await loadTrashCount(customerId);
      entry.textContent = `Papierkorb (${n})`;
    } catch {
      entry.textContent = "Papierkorb";
    }
  }
  document.getElementById("itdoku-tools-btn")?.addEventListener("click", () => {
    refreshCount();
  });
  entry.addEventListener("click", () => {
    openTrashDialog(customerId, {
      onRestored: () => {
        refreshCount();
        if (redraw) redraw();
        else drawItDoku(customerId, locations);
      },
    });
  });
  refreshCount();
}

// --- Kundenseite: Kopf-Aktionen je Reiter (Übersicht-Runde 2026-09-22) --------------------------
//
// Der Kopf der Kundenseite trägt genau eine Hauptaktion, und die hängt am offenen Reiter („Gerät
// anlegen" im Reiter Geräte, „Schrank anlegen" im Reiter Schränke …). Dazu kommen die Werkzeuge
// dieses Reiters als eigene Gruppe OBEN im Mehr-Menü. Jeder Reiter meldet beides hier an; ein
// Reiterwechsel räumt vorher ab (drawItDoku ruft setItDokuTabActions(null)).
//
// `primary`/`items`: {label, id?, run?}. Mit `run` verdrahtet diese Funktion den Klick selbst;
// ohne `run` nur die `id` — dann hängt der Reiter seinen Klick wie bisher per getElementById an
// (so behält renderRecordListSection seine gesamte Verdrahtung unverändert).
const ITDOKU_ADD_LABELS = {
  "general-devices": "Gerät anlegen",
  users: "Benutzer anlegen",
  "access-credentials": "Zugang anlegen",
  licenses: "Lizenz anlegen",
};
// Der Reiter „Lizenzen & Verträge" trägt zwei Abschnitte (Lizenzen, Verträge & Dienste), die
// unabhängig voneinander laden. Deshalb sind die Menügruppen nach Schlüssel abgelegt: jeder
// Abschnitt setzt seine eigene Gruppe (`key`), ohne die des anderen zu überschreiben.
// setItDokuTabActions(null) räumt alles ab (Reiterwechsel). Ein Aufruf mit `primary` setzt die
// Hauptaktion; ohne `primary` bleibt die vorhandene stehen.
//
// Generation (Review P3): jeder Reiterwechsel zählt itDokuTabGeneration hoch. Ein Abschnitt merkt
// sich die Generation, BEVOR er lädt (itDokuTabToken()), und reicht sie als `token` mit. Kommt
// seine Antwort erst nach einem Reiterwechsel an, passt die Generation nicht mehr, und seine
// Aktionen landen NICHT im Menü des neuen Reiters. Ohne `token` (Aufrufer ausserhalb der
// Kundenseite) gilt der Aufruf wie bisher.
const itDokuTabGroups = new Map();
let itDokuTabGeneration = 0;
function itDokuTabToken() {
  return itDokuTabGeneration;
}
const PLUS_ICON =
  stackIcon("plus", 16);

function setItDokuTabActions(actions) {
  const primarySlot = document.getElementById("itdoku-primary");
  const menuSlot = document.getElementById("itdoku-tab-menu");
  if (!primarySlot || !menuSlot) return false;
  if (actions && actions.token !== undefined && actions.token !== itDokuTabGeneration) return false;
  if (!actions) {
    itDokuTabGeneration += 1;
    itDokuTabGroups.clear();
    primarySlot.textContent = "";
    menuSlot.textContent = "";
    return true;
  }
  if (actions.primary !== undefined) {
    primarySlot.textContent = "";
    if (actions.primary && meState.canWrite) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-primary";
      if (actions.primary.id) b.id = actions.primary.id;
      b.innerHTML = PLUS_ICON + " " + escapeHtml(actions.primary.label);
      if (actions.primary.run) b.addEventListener("click", actions.primary.run);
      primarySlot.appendChild(b);
    }
  }
  if (actions.items) {
    itDokuTabGroups.set(actions.key || "tab", {
      label: actions.groupLabel || "Dieser Reiter",
      items: actions.items.filter(Boolean),
    });
  }
  menuSlot.textContent = "";
  for (const group of itDokuTabGroups.values()) {
    if (group.items.length === 0) continue;
    menuSlot.insertAdjacentHTML("beforeend", `<div class="menu-label" role="presentation">${escapeHtml(group.label)}</div>`);
    for (const it of group.items) {
      const el = document.createElement(it.href ? "a" : "button");
      if (it.href) {
        el.href = it.href;
        if (it.download) el.setAttribute("download", "");
      } else el.type = "button";
      el.className = "menu-item";
      el.setAttribute("role", "menuitem");
      if (it.id) el.id = it.id;
      el.textContent = it.label;
      if (it.run) el.addEventListener("click", it.run);
      menuSlot.appendChild(el);
    }
    menuSlot.insertAdjacentHTML("beforeend", '<div class="menu-sep" role="separator"></div>');
  }
  return true;
}

// Kundenkontext der Shell: eine Kundenseite meldet ihren Kunden. Seit 2026-09-23 setzt das den
// Chip nicht mehr von selbst (er bleibt leer, bis jemand einen Kunden wählt); ist schon einer
// gewählt, folgt der Chip — er zeigt nie einen anderen Kunden als die Seite. Nur mit zentraler ID.
function setShellCustomer(customer) {
  if (window.stackPrintBrand) window.stackPrintBrand.setCustomer(customer && customer.central_id);
  if (!customer || !customer.central_id) return;
  activeCentralCustomerId = customer.central_id;
  const shell = window.stackShell;
  if (!shell || typeof shell.followCustomer !== "function") return;
  shell.followCustomer({ id: customer.central_id, name: customer.name, number: customer.number || "" });
}

// Einmaliger Merker: „IP-Plan" im Mehr-Menü öffnet den Netzwerk-Reiter mit aufgeklapptem IP-Plan.
let itDokuFocusIpPlan = false;
// Fix-Runde 1 (I6): welcher Abschnitt im Netzwerk-Reiter aufgehen soll ("plan"/"conn"/"vlan", aus
// einer alten Adresse über legacyRedirect) und die Gerät-Hervorhebung für den Netzwerkplan
// ("Im Netzwerkplan zeigen" aus der Geräteakte). Beide einmalig, wie itDokuFocusIpPlan oben.
let itDokuFocusNetzFold = null;
let itDokuFocusGeraet = null;
// Ordner der Off-/Onboarding-Checklisten (tools-routes.js, CHECKLIST_FOLDER).
const CHECKLIST_FOLDER = "Onboarding und Offboarding";

async function confirmDeleteCustomer(customerId, customer) {
  if (
    !await stackDialog.confirm(
      `"${customer.name}" wirklich löschen? Das entfernt UNWIDERRUFLICH alle Schränke, Geräte, Verbindungen, Zugänge, Lizenzen, Dokumente und die Netzwerk-Übersicht dieses Kunden.`
    )
  )
    return;
  try {
    await api(`/api/customers/${customerId}`, { method: "DELETE" });
    window.location.hash = "#/kunden";
  } catch (err) {
    stackDialog.error(err.message);
  }
}

function wireItDokuMoreMenu(customerId, customer, locations) {
  const on = (id, fn) => document.getElementById(id)?.addEventListener("click", fn);
  on("itdoku-ipplan-btn", () => {
    itDokuActiveTab = "network-overview";
    itDokuFocusIpPlan = true;
    drawItDoku(customerId, locations);
  });
  on("itdoku-checklists-btn", () => {
    const state = docListStateFor(customerId);
    state.folder = CHECKLIST_FOLDER;
    state.tag = "";
    state.q = "";
    state.showDeleted = false;
    itDokuActiveTab = "documents";
    drawItDoku(customerId, locations);
  });
}

