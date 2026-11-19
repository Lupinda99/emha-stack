// Geräte: gemeinsame Bausteine (Agent-Kontakt, Relativzeit, Vorschläge, Live-Inventar)
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app-audit.js geladen — Reihenfolge nicht ändern.

// ============================================================================
// Geräte: gemeinsame Bausteine
// ----------------------------------------------------------------------------
// Seit dem Ninja-Umbau (Welle 1, 2026-09-30) hat jedes Gerät eine eigene Seite in voller Breite
// (device-page-ui.js, #/kunden/:id/geraete/:dev[/:reiter[/:unter]]) und Kunde › Geräte ist eine
// dichte Tabelle (device-table-ui.js) — die frühere Geräteansicht „Liste links, Gerät rechts" ist
// entfallen. Hier bleibt, was beide und andere Ansichten gemeinsam brauchen: Kontaktzustand,
// Relativzeit, Agent-Zeilen für device-list-merge.js, Bearbeiten-Dialog, Doku-Vorschläge,
// Live-Inventar und die Faktenhelfer.
// ============================================================================

// Wann gilt ein Gerät als "meldet sich"? Bis der Collector regelmäßig läuft
// (Stufe 2) ist last_seen_at der Zeitpunkt des letzten Importlaufs, danach der
// des letzten Kontakts. Die Schwellen sind absichtlich großzügig: ein Gerät,
// das sich alle fünf Minuten melden soll, ist nach zehn Minuten Stille
// auffällig, nicht nach sechs.
const DEVICE_ONLINE_MINUTES = 10;
const DEVICE_STALE_HOURS = 24;

// agent (optional): ein verknüpfter Agent zählt als Lebenszeichen. Vorher stand im Kopf
// „Noch nie gemeldet" neben „Agent 2.7.0, Kontakt vor 3 Tagen", weil nur der Collector-Zeitstempel
// des Geräts galt (Nutzer-Screenshot 2026-09-29).
function deviceStatus(device, agent) {
  const times = [device.last_seen_at, agent && (agent.last_heartbeat_at || agent.last_seen_at)].filter(Boolean).map((t) => new Date(t).getTime()).filter((t) => !Number.isNaN(t));
  if (!times.length) {
    return { key: "never", dot: "is-never", label: "Noch nie gemeldet" };
  }
  const ageMs = Date.now() - Math.max(...times);
  const minutes = ageMs / 60000;
  if (minutes <= DEVICE_ONLINE_MINUTES) {
    return { key: "online", dot: "is-ok", label: `Zuletzt ${relativeTimeDe(ageMs)}` };
  }
  if (minutes <= DEVICE_STALE_HOURS * 60) {
    return { key: "recent", dot: "is-stale", label: `Zuletzt ${relativeTimeDe(ageMs)}` };
  }
  return { key: "stale", dot: "is-stale", label: `Zuletzt ${relativeTimeDe(ageMs)}` };
}

// Deutsche Relativzeit ohne Bibliothek. Intl.RelativeTimeFormat kann das zwar,
// braucht aber für jede Einheit eine eigene Entscheidung — und "vor 90 Minuten"
// statt "vor 2 Stunden" ist genau die Art Detail, die man dann doch von Hand
// nachbessert.
function relativeTimeDe(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return "vor wenigen Sekunden";
  const m = Math.round(s / 60);
  if (m < 60) return `vor ${m} Minute${m === 1 ? "" : "n"}`;
  const h = Math.round(m / 60);
  if (h < 24) return `vor ${h} Stunde${h === 1 ? "" : "n"}`;
  const d = Math.round(h / 24);
  if (d < 31) return `vor ${d} Tag${d === 1 ? "" : "en"}`;
  const mo = Math.round(d / 30);
  if (mo < 12) return `vor ${mo} Monat${mo === 1 ? "" : "en"}`;
  return `vor über einem Jahr`;
}

// Zustand des Agenten aus denselben Feldern, die agentContact schon nutzt — hier
// nur auf die fünf groben Zustände von mergeDeviceRows verdichtet, keine neue Logik.
function agentMergeState(a) {
  if (a.approval_pending_at) return "pending";
  if (a.status === "revoked") return "offline";
  const c = agentContact(a);
  if (c.dot === "is-ok") return "online";
  if (c.dot === "is-stale") return "warn";
  return "offline";
}
function toMergeAgent(a) {
  return {
    id: a.id,
    general_device_id: a.general_device_id,
    hostname: a.hostname,
    state: agentMergeState(a),
    type: a.device_type || "",
    location: a.location_name || "",
    // Fix-Runde 1 (I4): gesperrt/deinstalliert OHNE Gerät bekommt keine eigene "nur Agent"-Zeile
    // mehr (device-list-merge.js filtert das). Mit Gerät zählt der Zustand trotzdem mit — ein
    // gesperrter Zweitagent an einem sonst aktiven Gerät darf dessen Zeile nur dann verschlechtern,
    // wenn er wirklich der bessere (oder einzige) Zustand ist (dieselbe Datei, statePriority).
    retired: a.status === "revoked" || a.status === "disabled",
  };
}

// Anlegen/Bearbeiten eines Doku-Geräts (Dialog aus der generischen Datensatzliste). Nach dem
// Speichern neu zeichnen — auf der Geräteseite mit frischen Daten (dpReload).
const GENERAL_DEVICES_RT = () => RECORD_TYPES.find((r) => r.key === "general-devices");
async function openDeviceEditDialog(customerId, deviceId) {
  const rt = GENERAL_DEVICES_RT();
  const [list] = await Promise.all([api(`/api/customers/${customerId}/${rt.key}`), loadRecordDialogCaches(rt, customerId)]);
  const item = deviceId == null ? null : (list.items || []).find((d) => String(d.id) === String(deviceId));
  if (deviceId != null && !item) { stackDialog.error("Gerät nicht gefunden."); return; }
  openRecordEditDialog(rt, customerId, item, () => (typeof dpReload === "function" ? dpReload() : route()));
}

// --- Doku-Vorschläge am Gerät (Masterplan Kap. 54/122) ---------------------------------------
//
// Was der Agent anders sieht als die Dokumentation, liegt hier als Vorschlag. Drei Antworten
// (Kap. 54): übernehmen, ignorieren, oder dieses Feld künftig ohne Rückfrage vom Agenten nehmen.
// Bis jemand antwortet, ändert sich in der Dokumentation nichts.
const SUGGESTION_FIELD_LABELS = {
  name: "Name", ip_adresse: "IP-Adresse", mac_adresse: "MAC-Adresse", os: "Betriebssystem",
  geraetetyp: "Gerätetyp", standort: "Standort (Freitext)", bemerkungen: "Bemerkungen",
  machine_guid: "Machine GUID", smbios_uuid: "SMBIOS UUID", serial: "Seriennummer", ad_object_guid: "AD ObjectGUID",
};

function suggestionsPanelHtml(suggestions) {
  if (!suggestions || suggestions.length === 0) return "";
  const n = suggestions.length;
  // Befund 6: Übernehmen schreibt einen agentengelieferten Wert in die Dokumentation und
  // verlangt seither rmm.agent.link. Ohne das Recht bleibt die Liste sichtbar (sehen darf sie
  // jeder), aber ohne Knöpfe — entscheiden tut ohnehin der Server.
  const mayDecide = can("rmm.agent.link");
  return `
    <section class="dash-card sugg-panel" aria-labelledby="sugg-title">
      <header class="dash-card-head">
        <h2 id="sugg-title">${n} erkannte ${n === 1 ? "Änderung" : "Änderungen"}</h2>
        <span class="muted">vom Agenten gemeldet — noch nichts davon übernommen</span>
      </header>
      <ul class="sugg-list">
        ${suggestions
          .map(
            (s) => `<li class="sugg-row" data-id="${s.id}">
              <div class="sugg-field">${escapeHtml(SUGGESTION_FIELD_LABELS[s.field_name] || s.field_name)}</div>
              <div class="sugg-values">
                <span class="sugg-old">${escapeHtml(s.documented_value || "—")}</span>
                <span class="sugg-arrow" aria-hidden="true">→</span>
                <span class="sugg-new">${escapeHtml(s.kind === "append" && s.documented_value ? `${s.documented_value} · ${s.detected_value}` : s.detected_value)}</span>
              </div>
              ${mayDecide ? `<div class="cluster sugg-actions">
                <button type="button" class="btn btn-sm btn-primary" data-decide="accept">Übernehmen</button>
                <button type="button" class="btn btn-sm btn-ghost" data-decide="ignore">Ignorieren</button>
                <button type="button" class="btn btn-sm btn-ghost" data-decide="accept_always"
                        title="Dieses Feld künftig ohne Rückfrage vom Agenten übernehmen">Künftig automatisch</button>
              </div>` : `<div class="text-xs muted">Zum Übernehmen fehlt das Recht.</div>`}
            </li>`
          )
          .join("")}
      </ul>
    </section>`;
}

// Live-Inventar (Kap. 56): das, was der Agent zuletzt über sich gemeldet hat — als eigene Ebene,
// schreibgeschützt, ohne Kopieren in Doku-Felder.
function liveInventoryHtml(inv) {
  if (!inv || !inv.server) return "";
  const srv = inv.server;
  const list = (a) => (Array.isArray(a) && a.length ? a.join(", ") : "");
  return `<div class="dash-subsection live-inv">
    <h3>Live-Inventar <span class="muted">schreibgeschützt, vom Agenten am ${window.stackFormat.dateTime(inv.received_at)}</span></h3>
    <dl class="facts">
      ${factHtml("Hersteller / Modell", [srv.manufacturer, srv.model].filter(Boolean).join(" "))}
      ${factHtml("Seriennummer", srv.serialNumber, true)}
      ${factHtml("Betriebssystem", srv.os)}
      ${factHtml("Domäne", srv.domain)}
      ${factHtml("Rollen", list(srv.roles))}
      ${factHtml("IP-Adressen", list(srv.ipAddresses), true)}
      ${factHtml("MAC-Adressen", list(srv.macAddresses), true)}
      ${factHtml("Gerätetyp (erkannt)", srv.deviceType)}
      ${inv.n_vms ? factHtml("Virtuelle Maschinen", String(inv.n_vms)) : ""}
      ${inv.n_printers ? factHtml("Drucker", String(inv.n_printers)) : ""}
      ${inv.n_computers ? factHtml("Computer im AD", String(inv.n_computers)) : ""}
      ${factHtml("Collector", inv.collector_version)}
    </dl>
  </div>`;
}

// --- Kleinkram -------------------------------------------------------------------------------

function factHtml(label, value, mono) {
  const has = value !== null && value !== undefined && String(value).trim() !== "";
  if (!has) return "";
  return `<div class="fact">
    <dt>${escapeHtml(label)}</dt>
    <dd${mono ? ' class="mono"' : ""}>${escapeHtml(String(value))}</dd>
  </div>`;
}

function uptimeText(seconds) {
  // BIGINT kommt aus node-postgres als Zeichenkette — ohne Umwandlung wäre das eine Textaddition.
  const s = Number(seconds || 0);
  if (!s) return "";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d > 0 ? `${d} Tage, ${h} Stunden` : `${h} Stunden`;
}

function fieldHtml(label, value, extraClass) {
  const has = value !== null && value !== undefined && String(value).trim() !== "";
  return `<div>
    <dt>${escapeHtml(label)}</dt>
    <dd class="${has ? extraClass || "" : "is-empty"}">${has ? escapeHtml(String(value)) : "nicht dokumentiert"}</dd>
  </div>`;
}

