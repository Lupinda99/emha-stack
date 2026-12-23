// racks-patch-ui.js — Patchen (2026-12-21): Patch-Modus in Schrank- und Raumansicht (?modus=patchen), Weg verfolgen,
// „Reihe patchen", Dosen am Patchfeld (Gebäudeverkabelung), Patchliste, Dosenliste, Kabel-Beschriftung.
//
// Regeln ohne DOM in racks-patch.js (window.dokuRackPatch) – dieselben prüft der Server (rack-patch-routes.js) unter
// Sperre, bevor er schreibt. Gesteckt wird über POST /api/customers/:id/patch (mehrere Schritte, alles oder nichts);
// die Antwort trägt die Gegen-Schritte für „Rückgängig".
//
// Bedienung im Patch-Modus: Klick auf einen freien Anschluss, Klick auf einen zweiten → Kabel gesteckt, mit Zweck, Farbe,
// Kabelart und Länge aus der Vorgabeleiste (Länge auf Wunsch aus der Lage geschätzt). Klick auf einen belegten Anschluss
// zeigt Gegenstelle und Weg mit „Trennen" und „Umstecken". Strg+Z nimmt den letzten Schritt zurück, Esc bricht ab.
// Anschlüsse sind Knöpfe (Tab, Enter). Zustände stehen als Form UND Wort am Anschluss (title/aria-label) und in der Legende.

const patchUi = {
  on: false,
  pending: null, // { portId, text }
  moving: null, // { connId, fromPortId, text }
  undo: [], // [{ label, ops, customerId }]
  filterFree: false,
  filterPurpose: "",
  barOpen: null, // Vorgabeleiste aufgeklappt? null = noch nicht gewählt: patchBarDefaultOpen()
  graph: null,
  data: null,
  customerId: null,
  pathPortId: null,
  status: "",
  ctx: null,
  // Sitzung des Patch-Modus: der Server bindet seine Rückgängig-Nachweise daran (nur hier gesteckte Kabel lassen sich
  // ohne Löschrecht zurücknehmen). Neu je Seitenaufruf und je Kunde.
  session: "",
};

function patchNewSession() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  patchUi.session = [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Trennen, Umstecken und Abnehmen brauchen „Einträge in den Papierkorb legen“ (wie Löschen); nur fürs Anzeigen.
const patchMayDelete = () => meState.canWrite && can("doku.delete");
const PATCH_NO_DELETE = "Trennen, Umstecken und Abnehmen brauchen das Recht „Einträge in den Papierkorb legen“.";

const PATCH_DEFAULTS_KEY = "doku_patch_defaults";
const PATCH_LENGTHS = [25, 50, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000];

function patchDefaults() {
  let d = {};
  try {
    d = JSON.parse(localStorage.getItem(PATCH_DEFAULTS_KEY) || "{}") || {};
  } catch {
    d = {};
  }
  return { purpose: d.purpose || "daten", cable_color: d.cable_color || "", cable_type: d.cable_type ?? "Cat6a", length: d.length || "auto" };
}

// Finger-/Schmalgerät: dort startet der Patch-Modus der Schrankansicht mit mindestens 2× (Anschlüsse ≥ 44 px). Seit
// 2026-12-21 gibt es dafür keinen eigenen Zoom mehr: derselbe Regler wie für die Höchstgröße (racks-canvas-ui.js
// rackViewZoom), die gemerkte Wahl gewinnt.
const patchIsTouch = () => !!(window.matchMedia && window.matchMedia("(max-width: 640px), (pointer: coarse)").matches);
// Die Vorgabeleiste ist am Handy zu Beginn eingeklappt (die Zeichnung soll auf den Bildschirm), am Rechner offen.
const patchBarDefaultOpen = () => !patchIsTouch();

function patchSaveDefaults(next) {
  try {
    localStorage.setItem(PATCH_DEFAULTS_KEY, JSON.stringify(next));
  } catch {
    /* privater Modus: Vorgaben gelten nur für diese Seite */
  }
}

// Adresse einer Schrank- oder Raumansicht mit Seite und Modus. kind 'rack' | 'room'.
function patchViewHash(kind, id, side, on, extra = "") {
  const q = new URLSearchParams();
  if (side === "rear") q.set("seite", "hinten");
  else if (side === "3d") q.set("seite", "3d");
  if (on) q.set("modus", "patchen");
  const s = q.toString();
  return `#/${kind === "room" ? "raum" : "schrank"}/${id}${s ? `?${s}` : ""}${s && extra ? `&${extra}` : !s && extra ? `?${extra}` : ""}`;
}

async function patchLoadGraph(customerId) {
  try {
    patchUi.data = await api(`/api/customers/${customerId}/patch`);
  } catch {
    patchUi.data = { racks: [], devices: [], connections: [], outlets: [], locations: [] };
  }
  if (patchUi.customerId !== customerId) {
    patchUi.pending = null;
    patchUi.moving = null;
    patchUi.undo = [];
    patchNewSession();
  }
  patchUi.customerId = customerId;
  patchUi.graph = window.dokuRackPatch.buildGraph(patchUi.data);
  // Ein vorgemerkter Port, den es nicht mehr gibt oder der inzwischen belegt ist, fällt weg.
  if (patchUi.pending && (!patchUi.graph.ports.has(patchUi.pending.portId) || patchUi.graph.connByPort.has(patchUi.pending.portId))) patchUi.pending = null;
  if (patchUi.moving && !patchUi.graph.conns.has(patchUi.moving.connId)) patchUi.moving = null;
  return patchUi.graph;
}

function patchPortText(portId) {
  const g = patchUi.graph;
  const hit = g && g.ports.get(portId);
  if (!hit) return "?";
  const rack = g.racks.get(hit.device.rack_id);
  return `${rack ? `${rack.name} › ` : ""}${hit.device.name}, ${window.dokuRackModel.portDisplay(hit.port, hit.device)}`;
}

function patchPortInfo(portId) {
  const hit = patchUi.graph && patchUi.graph.ports.get(portId);
  if (!hit) return null;
  return { portId, deviceId: hit.device.id, kind: hit.port.kind, patch: hit.device.type === "patchpanel" };
}

// Lage eines Ports für die Längenschätzung (racks-patch.js estimateLengthCm).
function patchPortLocation(portId) {
  const g = patchUi.graph;
  const hit = g && g.ports.get(portId);
  if (!hit) return null;
  const d = hit.device;
  const rack = g.racks.get(d.rack_id);
  if (!rack) return null;
  const lay = window.dokuRackLibrary.portPositions(d);
  const pl = lay.ports.find((p) => p.portId === portId);
  const shelf = d.shelf_id ? g.devices.get(d.shelf_id) : null;
  const posU = shelf ? shelf.position_u : d.position_u;
  const hU = (shelf ? shelf.height_u : d.height_u) || 1;
  return {
    rackId: d.rack_id, u: (posU - 1) + (pl ? pl.y : 0.5) * hU, x: pl ? pl.x : 0.5,
    side: pl ? pl.rackFace : window.dokuRackModel.sideOf(d), rackHeightU: rack.height_u, rackDepthMm: rack.depth_mm,
    room: rack.room_id ? { id: rack.room_id, row: rack.room_row, pos: rack.room_pos } : null,
  };
}

// Zustand eines Anschlusses im Patch-Modus: state + Wort für title/aria-label.
function patchPortState(portId) {
  const g = patchUi.graph;
  if (!g) return { state: "frei", word: "frei" };
  const busy = g.connByPort.get(portId);
  const ref = patchUi.moving ? { portId: patchUi.moving.keepPortId } : patchUi.pending;
  if (patchUi.pending && patchUi.pending.portId === portId) return { state: "gewaehlt", word: "ausgewählt (Startpunkt)" };
  if (patchUi.moving && patchUi.moving.fromPortId === portId) return { state: "gewaehlt", word: "wird umgesteckt" };
  if (busy) return { state: "belegt", word: `belegt → ${window.dokuRackPatch.hopPortText(g, busy.port_a_id === portId ? busy.port_b_id : busy.port_a_id)}` };
  if (!ref) return { state: "frei", word: "frei" };
  const a = patchPortInfo(ref.portId);
  const b = patchPortInfo(portId);
  const res = window.dokuRackPatch.checkConnect({ ...a, busy: "" }, { ...b, busy: "" });
  if (res.errors.length) return { state: "unpassend", word: `passt nicht: ${res.errors[0]}` };
  if (res.warnings.length) return { state: "hinweis", word: `passt mit Hinweis: ${res.warnings[0]}` };
  return { state: "passend", word: "frei, passt" };
}

// Patch-Modus: Anschlüsse mit Zustand (Klasse = Form, Wort im title/aria-label), Filter, Weg.
function patchDecorate(container) {
  if (!patchUi.on || !patchUi.graph) return;
  const M = window.dokuRackModel;
  container.querySelectorAll(".port[data-port-id]").forEach((el) => {
    const id = Number(el.dataset.portId);
    const st = patchPortState(id);
    el.classList.add("pt", `pt-${st.state}`);
    const conn = patchUi.graph.connByPort.get(id);
    const filtered = (patchUi.filterFree && st.state === "belegt") || (patchUi.filterPurpose && conn && M.effectivePurpose(conn) !== patchUi.filterPurpose);
    el.classList.toggle("pt-filtered", !!filtered);
    const base = (el.getAttribute("aria-label") || "").split(" — ")[0];
    el.setAttribute("aria-label", `${base} — ${st.word}`);
    el.title = `${base} — ${st.word}`;
  });
  patchMarkRear(container);
}

// Rückseite eines Patchfeld-Anschlusses: Dose oder Strecke (Gebäudeverkabelung). Ein Port „ohne Kabel“ ist vorn frei,
// kann hinten aber belegt sein — das steht am Anschluss als Zeichen (Form, nicht nur Farbe) und im Tooltip/aria-label.
function patchRearOf(portId) {
  return window.dokuRackPatch.rearOf(patchUi.graph, portId);
}

const PATCH_REAR_SEP = " · hinten: ";
function patchMarkRear(container) {
  if (!patchUi.graph) return;
  container.querySelectorAll(".port[data-port-id]").forEach((el) => {
    el.querySelector(":scope > .port-rear")?.remove();
    el.classList.remove("has-rear");
    const r = patchRearOf(Number(el.dataset.portId));
    if (!r) return;
    el.classList.add("has-rear");
    el.insertAdjacentHTML("beforeend", `<i class="port-rear is-${r.kind}" aria-hidden="true"></i>`);
    const label = (el.getAttribute("aria-label") || "").split(PATCH_REAR_SEP)[0];
    el.setAttribute("aria-label", `${label}${PATCH_REAR_SEP}${r.text}`);
    el.title = `${(el.title || label).split(PATCH_REAR_SEP)[0]}${PATCH_REAR_SEP}${r.text}`;
  });
}

// Schlüssel zu den Zeichen am Anschluss (unter der Kabellegende), nur wenn in diesem Schrank etwas auf einer Rückseite liegt.
function patchRearLegendHtml(rackIds) {
  const g = patchUi.graph;
  if (!g || !g.outletByPort.size) return "";
  const wanted = new Set(rackIds || []);
  let dose = 0;
  let strecke = 0;
  for (const [portId, o] of g.outletByPort) {
    const hit = g.ports.get(portId);
    if (!hit || !wanted.has(hit.device.rack_id)) continue;
    if (o.peer_port_id) strecke++;
    else dose++;
  }
  if (!dose && !strecke) return "";
  return `<span class="rear-legend no-print" aria-label="Rückseite der Patchfelder">Hinten:${dose ? ` <i class="port-rear is-dose is-key" aria-hidden="true"></i> Dose (${dose})` : ""}${strecke ? ` <i class="port-rear is-strecke is-key" aria-hidden="true"></i> Strecke (${strecke})` : ""}</span>`;
}

// Infozeile eines Geräts (3D-Auswahlleiste): was hinten an seinen Anschlüssen aufliegt. Leer, wenn nichts.
function patchRearInfoHtml(device) {
  const g = patchUi.graph;
  if (!g || !device) return "";
  const rows = [...(device.ports || [])].sort((a, b) => a.port_number - b.port_number).map((p) => ({ p, r: patchRearOf(p.id) })).filter((x) => x.r);
  if (!rows.length) return "";
  const M = window.dokuRackModel;
  const shown = rows.slice(0, 8).map(({ p, r }) => `${M.portShort(p, device)}: ${r.text}`).join(" · ");
  return `<p class="muted text-sm rack-3d-rear"><strong>Hinten aufgelegt (${rows.length}):</strong> ${escapeHtml(shown)}${rows.length > 8 ? " …" : ""}</p>`;
}

// Weg: Ports und Kabel des gezeigten Wegs hervorheben (Schrank und Raum).
function patchHighlightPath(container) {
  const p = patchPathFor(patchUi.pathPortId);
  if (!p) return;
  const ids = new Set(p.path.hops.filter((h) => h.type === "port").map((h) => h.portId));
  const conns = new Set(p.path.connIds);
  container.querySelectorAll(".port[data-port-id]").forEach((el) => el.classList.toggle("is-path", ids.has(Number(el.dataset.portId))));
  container.querySelectorAll(".rack-cable[data-conn-id]").forEach((el) => el.classList.toggle("is-path", conns.has(Number(el.dataset.connId))));
  container.querySelectorAll(".rr-dev[data-device-id]").forEach((el) => {
    const devId = Number(el.dataset.deviceId);
    el.classList.toggle("is-path", [...ids].some((pid) => (patchUi.graph.ports.get(pid) || {}).device?.id === devId));
  });
}

function patchPathFor(portId) {
  if (!portId || !patchUi.graph || !patchUi.graph.ports.has(portId)) return null;
  const P = window.dokuRackPatch;
  const path = P.tracePath(patchUi.graph, portId);
  return { path, text: P.pathText(patchUi.graph, path) };
}

// Zeile „Weg: …" über der Zeichnung (Kopieren, Ausblenden).
function patchPathBarHtml() {
  const p = patchPathFor(patchUi.pathPortId);
  if (!p) return "";
  return `<div class="hint-bar patch-path-bar no-print">
    <span class="hint-bar-text"><strong>Weg</strong> <span class="patch-path-text" data-patch-path-text>${escapeHtml(p.text)}</span>
      <span class="muted">· ${p.path.connIds.length} Kabel${p.path.outletPortIds.length ? " · mit Dose" : ""} · hervorgehoben</span></span>
    <button type="button" class="btn btn-secondary btn-sm" data-patch-path-copy>Kopieren</button>
    <button type="button" class="btn btn-ghost btn-sm" data-patch-path-clear>Ausblenden</button>
  </div>`;
}

// „Ausblenden“ nimmt `weg=` auch aus der Adresse (sonst hebt Neuladen oder Zurück den Weg wieder hervor).
function patchDropWegParam() {
  const h = location.hash;
  const i = h.indexOf("?");
  if (i < 0) return;
  const q = new URLSearchParams(h.slice(i + 1));
  if (!q.has("weg")) return;
  q.delete("weg");
  const rest = q.toString();
  history.replaceState(null, "", location.pathname + location.search + h.slice(0, i) + (rest ? `?${rest}` : ""));
}

function patchWirePathBar(container, redraw) {
  container.querySelector("[data-patch-path-copy]")?.addEventListener("click", (ev) => patchCopy(ev.currentTarget, container.querySelector("[data-patch-path-text]")?.textContent || ""));
  container.querySelector("[data-patch-path-clear]")?.addEventListener("click", () => {
    patchUi.pathPortId = null;
    patchDropWegParam();
    redraw();
  });
}

// Kopieren über den gemeinsamen Baustein (shared/copy.js: Rückmeldung am Knopf, Ansage für Vorleser).
function patchCopy(btn, text) {
  return stackCopy(btn, text, { announce: "Weg kopiert", iconSize: 14 });
}

// Block „Weg" und „Rückseite" im Verbindungsdialog eines Ports (auch ohne Patch-Modus und für Lesende).
function patchPortBlockHtml(portId) {
  const p = patchPathFor(portId);
  if (!p) return "";
  const hit = patchUi.graph.ports.get(portId);
  const isPanel = hit && hit.device.type === "patchpanel";
  const o = patchUi.graph.outletByPort.get(portId);
  const rear = !isPanel
    ? ""
    : `<p class="text-sm"><span class="muted">Rückseite:</span> ${
        o ? (o.peer_port_id ? `Strecke zu ${escapeHtml(window.dokuRackPatch.hopPortText(patchUi.graph, o.peer_port_id))}` : escapeHtml(window.dokuRackPatch.outletText(o))) : "nichts eingetragen"
      }${meState.canWrite ? ` <button type="button" class="btn btn-ghost btn-sm" data-patch-outlets="${hit.device.id}">Dosen und Rückseite …</button>` : ""}</p>`;
  return `<div class="patch-port-block">
    <p class="patch-path-line"><span class="muted">Weg:</span> <span data-patch-path-text>${escapeHtml(p.text)}</span></p>
    <div class="cluster">
      <button type="button" class="btn btn-ghost btn-sm" data-patch-path-copy>Weg kopieren</button>
      <button type="button" class="btn btn-ghost btn-sm" data-patch-path-show="${portId}">Weg zeigen</button>
    </div>
    ${rear}
  </div>`;
}

function patchWirePortBlock(scope, ctx) {
  if (!scope) return;
  scope.querySelector("[data-patch-path-copy]")?.addEventListener("click", (ev) => patchCopy(ev.currentTarget, scope.querySelector("[data-patch-path-text]")?.textContent || ""));
  scope.querySelector("[data-patch-path-show]")?.addEventListener("click", (ev) => {
    patchUi.pathPortId = Number(ev.currentTarget.dataset.patchPathShow);
    closeDialog();
    ctx.redraw();
  });
  scope.querySelector("[data-patch-outlets]")?.addEventListener("click", (ev) => {
    const devId = Number(ev.currentTarget.dataset.patchOutlets);
    closeDialog();
    openPatchOutletDialog(devId, ctx);
  });
}

// --- Vorgabeleiste ---------------------------------------------------------------------------------------------------

function patchBarHtml(kind) {
  const M = window.dokuRackModel;
  const P = window.dokuRackPatch;
  const d = patchDefaults();
  const opt = (v, label, sel) => `<option value="${escapeHtml(v)}"${v === sel ? " selected" : ""}>${escapeHtml(label)}</option>`;
  const status = patchUi.moving
    ? `Umstecken: <strong>${escapeHtml(patchUi.moving.text)}</strong> — jetzt den neuen Anschluss wählen. Esc bricht ab.`
    : patchUi.pending
      ? `Startpunkt: <strong>${escapeHtml(patchUi.pending.text)}</strong> — jetzt den zweiten Anschluss wählen${kind === "rack" ? " (auch auf der anderen Seite oder in einem Nachbarschrank)" : ""}. Esc bricht ab.`
      : patchUi.status
        ? escapeHtml(patchUi.status)
        : kind === "room"
          ? "Anschluss anklicken, dann den zweiten — auch im anderen Schrank."
          : "Ersten Anschluss anklicken, dann den zweiten — das Kabel ist gesteckt.";
  const last = patchUi.undo[patchUi.undo.length - 1];
  // Raum und Nebeneinander: Vorgaben zu Beginn eingeklappt, damit die Zeichnung im ersten Bildschirm steht.
  const barOpen = patchUi.barOpen ?? (kind === "room" ? false : patchBarDefaultOpen());
  const colorLabel = (id) => (P.COLORS.find((c) => c.id === id) || {}).label || "";
  const summary = [M.PURPOSE_LABELS[d.purpose], colorLabel(d.cable_color), d.cable_type, d.length === "auto" ? "Länge geschätzt" : d.length === "none" ? "ohne Länge" : window.dokuRackCables.lengthText(Number(d.length))].filter(Boolean).join(" · ");
  const buttons = `      <div class="cluster">
        <button type="button" class="btn btn-secondary btn-sm" data-patch-undo${last ? "" : " disabled"} title="${last ? `${escapeHtml(last.label)} — ` : ""}Strg+Z">Rückgängig${last && kind !== "room" ? `: ${escapeHtml(last.label)}` : ""}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-patch-row>Reihe patchen …</button>
        <button type="button" class="btn btn-secondary btn-sm" data-patch-bulk>Viele Kabel …</button>
        <button type="button" class="btn btn-primary btn-sm" data-patch-off>Fertig</button>
      </div>
`;
  const defaults = `    <details class="fold is-plain patch-defaults" data-patch-defaults${barOpen ? " open" : ""}>
    <summary>Vorgaben und Filter <span class="muted patch-defaults-sum">${escapeHtml(summary)}</span></summary>
    <div class="patch-bar-fields form-grid">
      <label class="field"><span>Zweck</span><select data-patch-default="purpose">${M.CABLE_PURPOSES.map((p) => opt(p, M.PURPOSE_LABELS[p], d.purpose)).join("")}</select></label>
      <label class="field"><span>Farbe</span><select data-patch-default="cable_color">${opt("", "—", d.cable_color)}${P.COLORS.map((c) => opt(c.id, c.label, d.cable_color)).join("")}</select></label>
      <label class="field"><span>Kabelart</span><select data-patch-default="cable_type">${opt("", "—", d.cable_type)}${CABLE_TYPES.map((t) => opt(t, t, d.cable_type)).join("")}</select></label>
      <label class="field"><span>Länge</span><select data-patch-default="length">${opt("auto", "aus der Lage schätzen", d.length)}${opt("none", "ohne Angabe", d.length)}${PATCH_LENGTHS.map((cm) => opt(String(cm), window.dokuRackCables.lengthText(cm), d.length)).join("")}</select></label>
    </div>
    <div class="patch-bar-tools">
      <label class="check"><input type="checkbox" data-patch-filter-free${patchUi.filterFree ? " checked" : ""}> nur freie</label>
      <label class="field patch-filter-purpose"><span>nur Zweck</span><select data-patch-filter-purpose>${opt("", "alle", patchUi.filterPurpose)}${M.CABLE_PURPOSES.map((p) => opt(p, M.PURPOSE_LABELS[p], patchUi.filterPurpose)).join("")}</select></label>
      <span class="patch-legend" aria-label="Legende">
        <span class="patch-key pt pt-frei" aria-hidden="true"></span> frei
        <span class="patch-key pt pt-belegt" aria-hidden="true"></span> belegt
        <span class="patch-key pt pt-gewaehlt" aria-hidden="true"></span> ausgewählt
        <span class="patch-key pt pt-passend" aria-hidden="true"></span> passt
        <span class="patch-key pt pt-hinweis" aria-hidden="true"></span> passt mit Hinweis
        <span class="patch-key pt pt-unpassend" aria-hidden="true"></span> passt nicht
      </span>
    </div>
    </details>
`;
  const statusLine = `<p class="patch-status" role="status" aria-live="polite">${status}${patchUi.pending || patchUi.moving ? ` <button type="button" class="btn btn-ghost btn-sm" data-patch-cancel>Abbrechen</button>` : ""}</p>`;
  // Raum und Nebeneinander (f6): eine kompakte Zeile, die beim Scrollen oben klebt — Status, Knöpfe, Vorgaben zum Aufklappen.
  if (kind === "room") {
    return `<section class="card patch-bar is-compact no-print" aria-label="Patch-Modus">
    <div class="patch-compact-row">${statusLine}${buttons}</div>
${defaults}  </section>`;
  }
  return `<section class="card patch-bar no-print" aria-label="Patch-Modus">
    <div class="patch-bar-head">
      <h2 class="patch-bar-title">Patch-Modus</h2>
${buttons}    </div>
${defaults}  </section>
  <div class="patch-statusbar no-print">${statusLine}</div>`;
}

function patchWireBar(container, ctx) {
  container.querySelectorAll("[data-patch-default]").forEach((sel) =>
    sel.addEventListener("change", () => {
      const d = patchDefaults();
      d[sel.dataset.patchDefault] = sel.value;
      patchSaveDefaults(d);
    })
  );
  container.querySelector("[data-patch-filter-free]")?.addEventListener("change", (ev) => {
    patchUi.filterFree = ev.target.checked;
    patchDecorate(container);
  });
  container.querySelector("[data-patch-filter-purpose]")?.addEventListener("change", (ev) => {
    patchUi.filterPurpose = ev.target.value;
    patchDecorate(container);
  });
  container.querySelector("[data-patch-defaults]")?.addEventListener("toggle", (ev) => {
    patchUi.barOpen = ev.currentTarget.open;
  });
  container.querySelector("[data-patch-undo]")?.addEventListener("click", () => patchUndo(ctx));
  container.querySelector("[data-patch-row]")?.addEventListener("click", () => openPatchRowDialog(ctx));
  container.querySelector("[data-patch-bulk]")?.addEventListener("click", () => openPatchBulkDialog(ctx));
  container.querySelector("[data-patch-off]")?.addEventListener("click", () => ctx.setMode(false));
  container.querySelector("[data-patch-cancel]")?.addEventListener("click", () => patchCancel(ctx));
}

function patchCancel(ctx) {
  patchUi.pending = null;
  patchUi.moving = null;
  patchUi.status = "Abgebrochen.";
  ctx.redraw();
}

// Strg+Z und Esc im Patch-Modus (einmal angemeldet; wirkt nur, solange eine Ansicht im Patch-Modus offen ist).
document.addEventListener("keydown", (ev) => {
  if (!patchUi.on || !patchUi.ctx || !document.querySelector(".patch-bar") || document.querySelector(".overlay .dialog-card, dialog[open]")) return;
  const t = ev.target;
  const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  if (ev.key === "Escape" && (patchUi.pending || patchUi.moving)) {
    ev.preventDefault();
    patchCancel(patchUi.ctx);
  } else if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === "z" && !typing) {
    ev.preventDefault();
    patchUndo(patchUi.ctx);
  }
});

// --- Stecken ---------------------------------------------------------------------------------------------------------

// Zweck für ein neues Kabel: Strom nur zwischen Stromanschlüssen (sonst lehnt der Server ab).
function patchPurposeFor(aKind, bKind, wanted) {
  const M = window.dokuRackModel;
  const power = aKind === "power" && bKind === "power";
  if (power) return M.POWER_PURPOSES.includes(wanted) ? wanted : "strom_a";
  return wanted === "strom_a" || wanted === "strom_b" ? "daten" : wanted;
}

function patchConnectOp(aId, bId) {
  const d = patchDefaults();
  const a = patchPortInfo(aId);
  const b = patchPortInfo(bId);
  const power = a && b && a.kind === "power" && b.kind === "power";
  const length = d.length === "auto" ? window.dokuRackPatch.estimateLengthCm(patchPortLocation(aId), patchPortLocation(bId)) : d.length === "none" ? null : Number(d.length);
  const purpose = patchPurposeFor(a && a.kind, b && b.kind, d.purpose);
  return {
    op: "connect", port_a_id: aId, port_b_id: bId,
    // „Daten" steht in der Datenbank als leerer Wert (wie beim Verbinden per Dialog).
    purpose: purpose === "daten" ? "" : purpose,
    cable_color: d.cable_color, cable_type: power ? "" : d.cable_type, length_cm: length || null,
  };
}

// Schritte ausführen; bei Hinweisen nachfragen („trotzdem"). Rückgabe die Antwort oder null.
async function patchRun(customerId, ops, { label, confirmed = false } = {}) {
  if (!patchUi.session) patchNewSession();
  const send = (confirm) => api(`/api/customers/${customerId}/patch`, { method: "POST", body: JSON.stringify({ ops, confirm, label, session: patchUi.session }) });
  try {
    const res = await send(confirmed);
    if (label) {
      patchUi.undo.push({ label, ops: res.undo, customerId });
      if (patchUi.undo.length > 30) patchUi.undo.shift();
    }
    return res;
  } catch (err) {
    if (err && err.status === 409 && err.data && err.data.needs_confirm) {
      const list = (err.data.warnings || []).slice(0, 6).join("\n");
      const ok = await stackDialog.confirm(`${list}${(err.data.warnings || []).length > 6 ? "\n…" : ""}\n\nTrotzdem stecken?`, { title: "Ungewöhnliche Verbindung", confirmLabel: "Trotzdem stecken" });
      if (!ok) return null;
      return patchRun(customerId, ops, { label, confirmed: true });
    }
    stackDialog.error(err.message);
    return null;
  }
}

async function patchUndo(ctx) {
  const last = patchUi.undo.pop();
  if (!last) {
    patchUi.status = "Nichts zum Rückgängigmachen.";
    ctx.redraw();
    return;
  }
  const res = await patchRun(last.customerId, last.ops, { confirmed: true });
  patchUi.status = res ? `Rückgängig gemacht: ${last.label}.` : `„${last.label}“ ließ sich nicht zurücknehmen (inzwischen geändert?).`;
  patchUi.pending = null;
  patchUi.moving = null;
  await ctx.reload();
}

// Klick (oder Enter) auf einen Anschluss im Patch-Modus.
async function patchClick(portId, ctx) {
  const g = patchUi.graph;
  if (!g || !g.ports.has(portId)) return;
  if (!meState.canWrite) return patchShowConnection(portId, ctx);
  const busy = g.connByPort.get(portId);
  if (patchUi.moving) {
    if (portId === patchUi.moving.fromPortId) return patchCancel(ctx);
    if (busy) return stackDialog.warn(`${patchPortText(portId)} ist belegt. Bitte einen freien Anschluss wählen.`);
    const m = patchUi.moving;
    const res = await patchRun(patchUi.customerId, [{ op: "move", id: m.connId, from_port_id: m.fromPortId, to_port_id: portId }], { label: `Umstecken auf ${patchPortText(portId)}` });
    if (!res) return;
    patchUi.moving = null;
    patchUi.status = `Umgesteckt: ${m.text} → ${patchPortText(portId)}.`;
    patchUi.pathPortId = portId;
    await ctx.reload();
    return;
  }
  if (busy) return patchShowConnection(portId, ctx);
  if (!patchUi.pending) {
    patchUi.pending = { portId, text: patchPortText(portId) };
    patchUi.status = "";
    ctx.redraw();
    ctx.focusPort?.(portId);
    return;
  }
  if (patchUi.pending.portId === portId) return patchCancel(ctx);
  const st = patchPortState(portId);
  if (st.state === "unpassend") return stackDialog.warn(st.word.replace(/^passt nicht: /, ""));
  const a = patchUi.pending.portId;
  const op = patchConnectOp(a, portId);
  const res = await patchRun(patchUi.customerId, [op], { label: `${patchPortText(a)} ↔ ${patchPortText(portId)}` });
  if (!res) return;
  patchUi.pending = null;
  patchUi.status = `Gesteckt: ${patchPortText(a)} → ${patchPortText(portId)}${op.length_cm ? ` (${window.dokuRackCables.lengthText(op.length_cm)})` : ""}. Strg+Z nimmt es zurück.`;
  await ctx.reload();
  ctx.focusPort?.(portId);
}

// Belegter Anschluss: Gegenstelle, Weg, Trennen, Umstecken.
function patchShowConnection(portId, ctx) {
  const g = patchUi.graph;
  const c = g.connByPort.get(portId);
  if (!c) return;
  const other = c.port_a_id === portId ? c.port_b_id : c.port_a_id;
  const M = window.dokuRackModel;
  const purpose = M.effectivePurpose(c);
  const facts = [M.PURPOSE_LABELS[purpose], c.cable_color ? window.dokuRackPatch.colorLabel(c.cable_color) : "", c.cable_type, Number.isInteger(c.length_cm) ? window.dokuRackCables.lengthText(c.length_cm) : ""].filter(Boolean);
  openDialog(`
    <h2>Verbindung</h2>
    <p class="conn-peer">${escapeHtml(patchPortText(portId))} → ${escapeHtml(patchPortText(other))}</p>
    <p class="text-sm"><span class="rack-cable-badge ${window.dokuRackCables.purposeClass(purpose)}">${M.PURPOSE_MARKS[purpose]}</span> ${escapeHtml(facts.join(" · "))}</p>
    ${patchPortBlockHtml(portId)}
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="pc-close">Schließen</button>
      ${ctx.openDetails ? `<button type="button" class="btn btn-ghost" id="pc-details">Details und Beschriftung …</button>` : ""}
      ${patchMayDelete() ? `<button type="button" class="btn btn-secondary" id="pc-move">Umstecken</button><button type="button" class="btn btn-danger" id="pc-cut">Trennen</button>` : ""}
    </div>
    ${meState.canWrite && !patchMayDelete() ? `<p class="muted text-sm">${PATCH_NO_DELETE}</p>` : ""}`);
  patchWirePortBlock(dialogContent, ctx);
  document.getElementById("pc-close").addEventListener("click", closeDialog);
  document.getElementById("pc-details")?.addEventListener("click", () => {
    closeDialog();
    ctx.openDetails(portId);
  });
  document.getElementById("pc-move")?.addEventListener("click", () => {
    closeDialog();
    patchUi.pending = null;
    patchUi.moving = { connId: c.id, fromPortId: portId, keepPortId: other, text: patchPortText(portId) };
    if (!patchUi.on) ctx.setMode(true);
    else ctx.redraw();
  });
  document.getElementById("pc-cut")?.addEventListener("click", async () => {
    closeDialog();
    const res = await patchRun(patchUi.customerId, [{ op: "disconnect", id: c.id }], { label: `Trennen ${patchPortText(portId)}` });
    if (!res) return;
    patchUi.status = `Getrennt: ${patchPortText(portId)} ↔ ${patchPortText(other)} (liegt im Papierkorb). Strg+Z steckt es wieder.`;
    await ctx.reload();
  });
}

// Raum: Gerät angeklickt → Anschluss wählen (große Knöpfe, auch auf dem Handy).
// Knöpfe einer Anschlussgruppe; Strom steht in einer eigenen Gruppe mit Überschrift (nie in der Reihe der Datenanschlüsse).
function pickButtonsHtml(ports, dev) {
  const M = window.dokuRackModel;
  return ports
    .map((p) => {
      const st = patchPortState(p.id);
      const rear = patchRearOf(p.id);
      const word = rear ? `${st.word}${PATCH_REAR_SEP}${rear.text}` : st.word;
      return `<button type="button" class="btn patch-pick pt pt-${st.state}${rear ? " has-rear" : ""}" data-pick="${p.id}" title="${escapeHtml(word)}" aria-label="${escapeHtml(`${M.portDisplay(p, dev)} — ${word}`)}">
          <span class="patch-pick-name">${escapeHtml(M.portShort(p, dev))}</span><span class="patch-pick-word">${escapeHtml(st.state === "belegt" ? "belegt" : st.state === "gewaehlt" ? "gewählt" : st.state === "unpassend" ? "passt nicht" : st.state === "hinweis" ? "Hinweis" : "frei")}</span></button>`;
    })
    .join("");
}
function pickGroupsHtml(ports, dev) {
  const power = ports.filter((p) => p.kind === "power");
  const data = ports.filter((p) => p.kind !== "power");
  if (!power.length) return `<div class="patch-pick-grid">${pickButtonsHtml(data, dev)}</div>`;
  return `${data.length ? `<h3 class="patch-pick-head">Daten</h3><div class="patch-pick-grid">${pickButtonsHtml(data, dev)}</div>` : ""}
    <h3 class="patch-pick-head">Strom</h3><div class="patch-pick-grid is-power">${pickButtonsHtml(power, dev)}</div>`;
}

function patchPickPort(deviceId, ctx) {
  const g = patchUi.graph;
  const dev = g && g.devices.get(deviceId);
  if (!dev) return;
  const M = window.dokuRackModel;
  const ports = [...(dev.ports || [])].sort((a, b) => a.port_number - b.port_number);
  openDialog(`
    <h2>${escapeHtml(dev.name)}: Anschluss wählen</h2>
    <p class="muted text-sm">${patchUi.pending ? `Startpunkt: ${escapeHtml(patchUi.pending.text)}` : patchUi.moving ? `Umstecken: ${escapeHtml(patchUi.moving.text)}` : "Ersten Anschluss wählen."}</p>
    ${ports.length ? pickGroupsHtml(ports, dev) : `<p>Dieses Gerät hat keine Anschlüsse.</p>`}
    <div class="actions"><button type="button" class="btn btn-ghost" id="pp-close">Schließen</button></div>`, { wide: true });
  document.getElementById("pp-close").addEventListener("click", closeDialog);
  dialogContent.querySelectorAll("[data-pick]").forEach((b) =>
    b.addEventListener("click", () => {
      closeDialog();
      patchClick(Number(b.dataset.pick), ctx);
    })
  );
}

// --- Reihe patchen ---------------------------------------------------------------------------------------------------

function patchDeviceOptions(selectedId, filter) {
  const g = patchUi.graph;
  const groups = [];
  for (const rack of g.racks.values()) {
    const devs = [...g.devices.values()].filter((d) => d.rack_id === rack.id && (d.ports || []).length && (!filter || filter(d)));
    if (!devs.length) continue;
    groups.push(`<optgroup label="${escapeHtml(rack.name)}">${devs.map((d) => `<option value="${d.id}"${d.id === selectedId ? " selected" : ""}>${escapeHtml(d.name)}</option>`).join("")}</optgroup>`);
  }
  return groups.join("");
}

function patchPortOptions(deviceId, selectedId) {
  const g = patchUi.graph;
  const dev = g.devices.get(deviceId);
  if (!dev) return "";
  const M = window.dokuRackModel;
  return [...dev.ports]
    .sort((a, b) => a.port_number - b.port_number)
    .map((p) => `<option value="${p.id}"${p.id === selectedId ? " selected" : ""}>${escapeHtml(M.portDisplay(p, dev))}${g.connByPort.has(p.id) ? " (belegt)" : ""}</option>`)
    .join("");
}

function openPatchRowDialog(ctx) {
  const g = patchUi.graph;
  if (!g) return;
  const all = [...g.devices.values()].filter((d) => (d.ports || []).length);
  const here = (d) => !ctx.rackIds || ctx.rackIds.includes(d.rack_id);
  const panel = all.find((d) => here(d) && d.type === "patchpanel") || all[0];
  const sw = all.find((d) => here(d) && d.type === "switch") || all.find((d) => d !== panel) || panel;
  if (!panel || !sw) {
    stackDialog.notice("Für „Reihe patchen“ braucht es zwei Geräte mit Anschlüssen.");
    return;
  }
  const firstFree = (d) => ([...d.ports].sort((a, b) => a.port_number - b.port_number).find((p) => !g.connByPort.has(p.id)) || d.ports[0]).id;
  openDialog(`
    <h2>Reihe patchen</h2>
    <p class="muted">Steckt mehrere Kabel der Reihe nach, z. B. Patchfeld-Ports 1–24 auf Switch-Ports 1–24. Erst Vorschau, dann ein Schritt — es wird alles gesteckt oder nichts.</p>
    <form id="pr-form" class="form-grid">
      <label class="field"><span>Von Gerät</span><select name="from_dev">${patchDeviceOptions(panel.id)}</select></label>
      <label class="field"><span>ab Anschluss</span><select name="from_port">${patchPortOptions(panel.id, firstFree(panel))}</select></label>
      <label class="field"><span>Schritt (von)</span><select name="from_step"><option value="1">jeder Anschluss</option><option value="2">jeder zweite (z. B. nur ungerade)</option></select></label>
      <label class="field"><span>Nach Gerät</span><select name="to_dev">${patchDeviceOptions(sw.id)}</select></label>
      <label class="field"><span>ab Anschluss</span><select name="to_port">${patchPortOptions(sw.id, firstFree(sw))}</select></label>
      <label class="field"><span>Schritt (nach)</span><select name="to_step"><option value="1">jeder Anschluss</option><option value="2">jeder zweite (z. B. nur ungerade)</option></select></label>
      <label class="field"><span>Anzahl Kabel</span><input name="count" type="number" min="1" max="${window.dokuRackPatch.LIMITS.rowCount}" value="${Math.min(24, panel.ports.length)}"></label>
    </form>
    <p class="muted text-sm">Zweck, Farbe, Kabelart und Länge kommen aus der Vorgabeleiste des Patch-Modus.</p>
    <div id="pr-preview" aria-live="polite"></div>
    <label class="check" id="pr-ack-row" hidden><input type="checkbox" id="pr-ack"> Hinweise gelesen, trotzdem stecken</label>
    <div id="pr-error" class="form-error field-error"></div>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="pr-cancel">Abbrechen</button>
      <button type="button" class="btn btn-primary" id="pr-go" disabled>Stecken</button>
    </div>`, { wide: true });
  const form = document.getElementById("pr-form");
  const preview = document.getElementById("pr-preview");
  const go = document.getElementById("pr-go");
  const ackRow = document.getElementById("pr-ack-row");
  const ack = document.getElementById("pr-ack");
  let plan = null;
  const M = window.dokuRackModel;
  const update = () => {
    const fd = new FormData(form);
    const fromDev = g.devices.get(Number(fd.get("from_dev")));
    const toDev = g.devices.get(Number(fd.get("to_dev")));
    plan = window.dokuRackPatch.rowPlan(
      { fromPorts: fromDev.ports, toPorts: toDev.ports, fromStart: Number(fd.get("from_port")), toStart: Number(fd.get("to_port")), count: Number(fd.get("count")), fromStep: Number(fd.get("from_step")), toStep: Number(fd.get("to_step")) },
      { busyText: (id) => (g.connByPort.has(id) ? `${patchPortText(id)} ist belegt.` : ""), info: (p) => patchPortInfo(p.id) }
    );
    const bad = plan.pairs.filter((x) => x.errors.length).length;
    const warn = plan.pairs.filter((x) => !x.errors.length && x.warnings.length).length;
    // Konflikte zuerst (mit Zähler), dann Zeilen mit Hinweis, dann die sauberen; die laufende Nummer bleibt die der Reihe.
    const ordered = window.dokuRackPatch.conflictsFirst(plan.pairs);
    preview.innerHTML = `${plan.short ? `<p class="form-error">! ${escapeHtml(plan.short)}</p>` : ""}
      <p><strong>${plan.pairs.length} Kabel</strong>${bad ? ` · <span class="st-danger">✕ ${bad} ${bad === 1 ? "Konflikt" : "Konflikte"}</span>` : ""}${warn ? ` · ! ${warn} mit Hinweis` : ""}</p>
      <div class="table-scroll"><table class="data-table"><thead><tr><th>Nr.</th><th>Von</th><th>Nach</th><th>Länge</th><th>Prüfung</th></tr></thead><tbody>
      ${ordered
        .map((x) => {
          const len = window.dokuRackPatch.estimateLengthCm(patchPortLocation(x.a.id), patchPortLocation(x.b.id));
          const check = x.errors.length ? `✕ ${escapeHtml(x.errors.join(" "))}` : x.warnings.length ? `! ${escapeHtml(x.warnings.join(" "))}` : "✓ passt";
          return `<tr class="${x.errors.length ? "is-error" : ""}"><td>${x.index}</td><td>${escapeHtml(M.portShort(x.a, fromDev))}</td><td>${escapeHtml(M.portShort(x.b, toDev))}</td><td>${len ? escapeHtml(window.dokuRackCables.lengthText(len)) : "—"}</td><td>${check}</td></tr>`;
        })
        .join("")}</tbody></table></div>`;
    ackRow.hidden = !warn;
    go.disabled = !plan.pairs.length || bad > 0 || !!plan.short || (warn > 0 && !ack.checked);
    go.textContent = plan.pairs.length ? `${plan.pairs.length} Kabel stecken` : "Stecken";
  };
  form.addEventListener("change", (ev) => {
    if (ev.target.name === "from_dev") form.from_port.innerHTML = patchPortOptions(Number(ev.target.value), firstFree(g.devices.get(Number(ev.target.value))));
    if (ev.target.name === "to_dev") form.to_port.innerHTML = patchPortOptions(Number(ev.target.value), firstFree(g.devices.get(Number(ev.target.value))));
    update();
  });
  form.addEventListener("input", update);
  ack.addEventListener("change", update);
  document.getElementById("pr-cancel").addEventListener("click", closeDialog);
  go.addEventListener("click", async () => {
    if (!plan || go.disabled) return;
    go.disabled = true;
    const ops = plan.pairs.map((x) => patchConnectOp(x.a.id, x.b.id));
    const res = await patchRun(patchUi.customerId, ops, { label: `Reihe patchen (${ops.length} Kabel)`, confirmed: ack.checked });
    if (!res) {
      go.disabled = false;
      return;
    }
    closeDialog();
    patchUi.status = `${ops.length} Kabel gesteckt. Strg+Z nimmt die ganze Reihe zurück.`;
    await ctx.reload();
  });
  update();
}

// --- Dosen und Rückseite eines Patchfelds (Gebäudeverkabelung, Massenpflege) -----------------------------------------

function openPatchOutletDialog(deviceId, ctx) {
  const g = patchUi.graph;
  const dev = g && g.devices.get(deviceId);
  if (!dev) return;
  const P = window.dokuRackPatch;
  const M = window.dokuRackModel;
  const dataPorts = (d) => [...d.ports].filter((p) => p.kind !== "power").sort((a, b) => a.port_number - b.port_number);
  const ports = dataPorts(dev);
  const locs = (patchUi.data.locations || []).map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join("");
  const otherPanels = [...g.devices.values()].filter((d) => d.type === "patchpanel" && d.id !== dev.id);
  const panelLabel = (d) => `${(g.racks.get(d.rack_id) || {}).name || ""} › ${d.name}`;
  const mayDelete = patchMayDelete();
  // Zustand je Port: was hinten aufliegen SOLL. Vorhandene Strecken sind genauso änderbar wie neue (Ziel-Patchfeld und
  // Ziel-Port je Zeile); der Server ersetzt beim Speichern, was bisher dort hing (Papierkorb, mit Nachfrage).
  const state = new Map();
  for (const p of ports) {
    const o = g.outletByPort.get(p.id);
    const peer = o && o.peer_port_id ? g.ports.get(o.peer_port_id) : null;
    state.set(p.id, {
      mode: o && o.peer_port_id ? "trunk" : "dose",
      label: o && !o.peer_port_id ? o.label || "" : "", room: o && !o.peer_port_id ? o.room || "" : "",
      loc: o && !o.peer_port_id && o.location_id ? String(o.location_id) : "", note: o && !o.peer_port_id ? o.note || "" : "",
      peerDev: peer ? peer.device.id : otherPanels[0] ? otherPanels[0].id : null,
      peerPort: o && o.peer_port_id ? o.peer_port_id : null,
      // Ohne Löschrecht bleibt Vorhandenes in seiner Art stehen (Texte einer Dose lassen sich trotzdem ändern).
      locked: !!o && !mayDelete,
      had: o ? (o.peer_port_id ? "trunk" : "dose") : "",
    });
  }
  const peerOptions = (st) => {
    const pd = g.devices.get(st.peerDev);
    if (!pd) return `<option value="">—</option>`;
    return `<option value="">Port wählen</option>${dataPorts(pd).map((q) => {
      const busy = g.outletByPort.has(q.id) && !(g.outletByPort.get(q.id).peer_port_id && state.has(g.outletByPort.get(q.id).peer_port_id));
      return `<option value="${q.id}"${q.id === st.peerPort ? " selected" : ""}>${escapeHtml(M.portShort(q, pd))}${busy ? " (hinten belegt)" : ""}</option>`;
    }).join("")}`;
  };
  const rowInner = (p) => {
    const st = state.get(p.id);
    const short = escapeHtml(M.portShort(p, dev));
    const panels = [...otherPanels];
    const cur = g.devices.get(st.peerDev);
    if (cur && !panels.includes(cur)) panels.push(cur);
    const canTrunk = panels.length > 0;
    const modeLock = st.locked ? " disabled" : "";
    const modeCell = canTrunk
      ? `<select name="mode" aria-label="Rückseite von ${short}"${modeLock}><option value="dose"${st.mode === "dose" ? " selected" : ""}>Dose</option><option value="trunk"${st.mode === "trunk" ? " selected" : ""}>Strecke</option></select>`
      : `<span class="muted">Dose</span>`;
    if (st.mode === "trunk") {
      return `<th scope="row" data-label="Port">${short}</th><td data-label="Hinten">${modeCell}</td>
        <td colspan="4" data-label="Strecke zu"><div class="patch-outlet-trunk">
          <select name="peer_dev" aria-label="Ziel-Patchfeld für ${short}"${modeLock}>${panels.map((d) => `<option value="${d.id}"${d.id === st.peerDev ? " selected" : ""}>${escapeHtml(panelLabel(d))}</option>`).join("")}</select>
          <select name="peer_port" aria-label="Ziel-Port für ${short}"${modeLock}>${peerOptions(st)}</select>
          ${st.locked ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-unlink>Strecke lösen</button>`}
        </div></td>`;
    }
    return `<th scope="row" data-label="Port">${short}</th><td data-label="Hinten">${modeCell}</td>
      <td data-label="Dose"><input type="text" name="label" maxlength="${P.LIMITS.outletLabel}" value="${escapeHtml(st.label)}" aria-label="Dose an ${short}"></td>
      <td data-label="Raum/Ort"><input type="text" name="room" maxlength="${P.LIMITS.outletRoom}" value="${escapeHtml(st.room)}" aria-label="Raum/Ort"></td>
      <td data-label="Standort"><select name="location_id" aria-label="Standort"><option value="">—</option>${locs}</select></td>
      <td data-label="Notiz"><input type="text" name="note" maxlength="${P.LIMITS.outletNote}" value="${escapeHtml(st.note)}" aria-label="Notiz"></td>`;
  };
  openDialog(`
    <h2>${escapeHtml(dev.name)}: Dosen und Rückseite</h2>
    <p class="muted">Was hinten an den Ports aufliegt (Gebäudeverkabelung, freiwillig): eine Dose mit Bezeichnung und Raum, oder eine Strecke zu einem anderen Patchfeld. Beides lässt sich hier jederzeit ändern – je Port oder für mehrere auf einmal. Der Port gilt als durchgehend — vorn gesteckt, hinten aufgelegt.</p>
    ${mayDelete ? "" : `<p class="muted text-sm">Neue Dosen und Strecken anlegen und Texte ändern geht. Vorhandene Dosen oder Strecken abnehmen, umlegen oder ersetzen braucht das Recht „Einträge in den Papierkorb legen“.</p>`}
    <fieldset class="patch-outlet-fill">
      <legend>Mehrere auf einmal</legend>
      <div class="form-grid">
        <label class="field"><span>Ports von</span><input type="number" id="po-from" min="1" value="1"></label>
        <label class="field"><span>bis</span><input type="number" id="po-to" min="1" value="${ports.length}"></label>
        <label class="field"><span>Dosen ab</span><input type="text" id="po-start" placeholder="z. B. 2.01"></label>
        <label class="field"><span>Raum/Ort</span><input type="text" id="po-room" placeholder="z. B. Büro 2"></label>
        <label class="field"><span>Standort</span><select id="po-loc"><option value="">—</option>${locs}</select></label>
      </div>
      <button type="button" class="btn btn-secondary btn-sm" id="po-fill">In die Liste übernehmen</button>
      ${otherPanels.length ? `<div class="form-grid patch-trunk">
        <label class="field"><span>Oder Strecke zu Patchfeld</span><select id="po-peer-dev">${otherPanels.map((d) => `<option value="${d.id}">${escapeHtml(panelLabel(d))}</option>`).join("")}</select></label>
        <label class="field"><span>ab Port</span><input type="number" id="po-peer-from" min="1" value="1"></label>
        <button type="button" class="btn btn-secondary btn-sm" id="po-trunk">Ports von–bis als Strecke auflegen</button>
      </div>` : ""}
    </fieldset>
    <div class="table-scroll"><table class="data-table patch-outlet-table"><thead><tr><th>Port</th><th>Hinten</th><th>Dose</th><th>Raum/Ort</th><th>Standort</th><th>Notiz</th></tr></thead>
      <tbody>${ports.map((p) => `<tr data-port="${p.id}">${rowInner(p)}</tr>`).join("")}</tbody></table></div>
    <div id="po-error" class="form-error field-error"></div>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="po-cancel">Abbrechen</button>
      <button type="button" class="btn btn-primary" id="po-save">Speichern</button>
    </div>`, { wide: true });
  const scope = dialogContent;
  const tbody = scope.querySelector(".patch-outlet-table tbody");
  const rowOf = (portId) => tbody.querySelector(`tr[data-port="${portId}"]`);
  // Eingaben einer Zeile in den Zustand übernehmen (vor dem Neuzeichnen und vor dem Speichern).
  const sync = (portId) => {
    const tr = rowOf(portId);
    const st = state.get(portId);
    if (!tr || !st) return st;
    const val = (name) => tr.querySelector(`[name="${name}"]`);
    if (val("label")) {
      st.label = val("label").value.trim();
      st.room = val("room").value.trim();
      st.loc = val("location_id").value;
      st.note = val("note").value.trim();
    }
    if (val("peer_port")) {
      st.peerDev = Number(val("peer_dev").value) || null;
      st.peerPort = Number(val("peer_port").value) || null;
    }
    return st;
  };
  const draw = (portId) => {
    const tr = rowOf(portId);
    const p = ports.find((x) => x.id === portId);
    if (!tr || !p) return;
    tr.innerHTML = rowInner(p);
    const sel = tr.querySelector('select[name="location_id"]');
    if (sel) sel.value = state.get(portId).loc;
  };
  ports.forEach((p) => draw(p.id));
  const errEl = document.getElementById("po-error");
  // Eine Verdrahtung für alle Zeilen: Art wechseln, Ziel-Patchfeld wechseln, Strecke lösen.
  tbody.addEventListener("change", (ev) => {
    const tr = ev.target.closest("tr[data-port]");
    if (!tr) return;
    const portId = Number(tr.dataset.port);
    const st = sync(portId);
    if (ev.target.name === "mode") {
      st.mode = ev.target.value;
      draw(portId);
      rowOf(portId).querySelector(st.mode === "trunk" ? '[name="peer_port"]' : '[name="label"]')?.focus();
    } else if (ev.target.name === "peer_dev") {
      st.peerPort = null;
      draw(portId);
      rowOf(portId).querySelector('[name="peer_port"]')?.focus();
    }
  });
  tbody.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-unlink]");
    if (!btn) return;
    const portId = Number(btn.closest("tr[data-port]").dataset.port);
    const st = sync(portId);
    st.mode = "dose";
    st.peerPort = null;
    draw(portId);
    rowOf(portId).querySelector('[name="label"]')?.focus();
  });
  const range = () => {
    const from = Math.max(1, Number(document.getElementById("po-from").value) || 1);
    const to = Math.min(ports.length, Number(document.getElementById("po-to").value) || ports.length);
    return ports.filter((_, i) => i + 1 >= from && i + 1 <= to);
  };
  document.getElementById("po-fill").addEventListener("click", () => {
    const list = range();
    const start = document.getElementById("po-start").value.trim();
    if (!start) return stackDialog.fieldError(errorScope(errEl), "Bitte die erste Dosenbezeichnung angeben (z. B. 2.01).");
    const labels = P.outletSeries(start, list.length);
    const room = document.getElementById("po-room").value.trim();
    const loc = document.getElementById("po-loc").value;
    if (list.some((p) => state.get(p.id).locked && state.get(p.id).had === "trunk")) {
      return stackDialog.fieldError(errorScope(errEl), `Mindestens ein Port trägt hinten eine Strecke. ${PATCH_NO_DELETE}`);
    }
    list.forEach((p, i) => {
      const st = sync(p.id);
      st.mode = "dose";
      st.peerPort = null;
      st.label = labels[i];
      if (room) st.room = room;
      if (loc) st.loc = loc;
      draw(p.id);
    });
  });
  document.getElementById("po-trunk")?.addEventListener("click", () => {
    const peerDev = g.devices.get(Number(document.getElementById("po-peer-dev").value));
    const peerPorts = dataPorts(peerDev);
    const from = Math.max(1, Number(document.getElementById("po-peer-from").value) || 1);
    const planned = range().map((p, i) => [p, peerPorts[from - 1 + i]]).filter(([, q]) => q);
    // Ohne Löschrecht nur auf freie Rückseiten (beide Enden) – sonst gleich erklären statt später abgelehnt zu werden.
    if (!mayDelete && planned.some(([p, q]) => g.outletByPort.has(p.id) || g.outletByPort.has(q.id))) {
      return stackDialog.fieldError(errorScope(errEl), `Mindestens ein Port ist hinten schon belegt. ${PATCH_NO_DELETE}`);
    }
    for (const [p, q] of planned) {
      const st = sync(p.id);
      st.mode = "trunk";
      st.peerDev = peerDev.id;
      st.peerPort = q.id;
      draw(p.id);
    }
  });
  document.getElementById("po-cancel").addEventListener("click", closeDialog);
  const saveBtn = document.getElementById("po-save");
  saveBtn.addEventListener("click", async () => {
    if (saveBtn.disabled) return; // Doppelklick (K6)
    const items = [];
    const clear = [];
    const targets = new Map(); // Ziel-Port → Port dieser Liste (je Ziel nur eine Strecke)
    for (const p of ports) {
      const st = sync(p.id);
      const o = g.outletByPort.get(p.id);
      const short = M.portShort(p, dev);
      if (st.mode === "trunk") {
        if (!st.peerPort) return stackDialog.fieldError(errorScope(errEl), `${short}: Bitte den Ziel-Port der Strecke wählen (oder die Zeile auf „Dose“ stellen).`);
        if (targets.has(st.peerPort)) return stackDialog.fieldError(errorScope(errEl), `${short} und ${targets.get(st.peerPort)} führen auf denselben Ziel-Port (${P.hopPortText(g, st.peerPort)}).`);
        targets.set(st.peerPort, short);
        if (o && o.peer_port_id === st.peerPort) continue; // unverändert
        items.push({ port_id: p.id, peer_port_id: st.peerPort });
        continue;
      }
      if (!st.label) {
        if (o) clear.push(p.id); // Dose ohne Bezeichnung bzw. gelöste Strecke: abnehmen
        continue;
      }
      const same = o && !o.peer_port_id && o.label === st.label && o.room === st.room && String(o.location_id || "") === st.loc && o.note === st.note;
      if (!same) items.push({ port_id: p.id, label: st.label, room: st.room, location_id: st.loc || null, note: st.note });
    }
    if (!items.length && !clear.length) {
      closeDialog();
      return;
    }
    if (clear.length && !mayDelete) return stackDialog.fieldError(errorScope(errEl), `Eine Dose ohne Bezeichnung würde abgenommen. ${PATCH_NO_DELETE}`);
    const send = (confirm) => api(`/api/customers/${patchUi.customerId}/outlets`, { method: "PUT", body: JSON.stringify({ items, clear, confirm }) });
    saveBtn.disabled = true;
    try {
      try {
        await send(false);
      } catch (err) {
        // Ersetzt etwas, das nicht ausdrücklich abgenommen wurde (auch am anderen Patchfeld): erst nachfragen.
        if (!(err && err.status === 409 && err.data && err.data.needs_confirm)) throw err;
        const list = (err.data.warnings || []).slice(0, 8).join("\n");
        const ok = await stackDialog.confirm(`${list}${(err.data.warnings || []).length > 8 ? "\n…" : ""}\n\nDie bisherigen Einträge gehen in den Papierkorb.`, { title: "Vorhandenes ersetzen?", confirmLabel: "Ersetzen" });
        if (!ok) return;
        await send(true);
      }
    } catch (err) {
      return stackDialog.fieldError(errorScope(errEl), err.message);
    } finally {
      saveBtn.disabled = false;
    }
    closeDialog();
    patchUi.status = `Rückseite von „${dev.name}“ gespeichert.`;
    await ctx.reload();
  });
}

// --- Listen und Druck (Paket D) --------------------------------------------------------------------------------------

function patchPrint(html) {
  let area = document.getElementById("rack-sheet-print");
  if (!area) {
    area = document.createElement("div");
    area.id = "rack-sheet-print";
    document.body.appendChild(area);
  }
  area.innerHTML = html;
  document.getElementById("patchlist-print")?.replaceChildren();
  const viewEl = document.getElementById("view");
  viewEl.classList.add("no-print");
  const overlay = document.querySelector(".overlay");
  overlay?.classList.add("no-print");
  const cleanup = () => {
    viewEl.classList.remove("no-print");
    overlay?.classList.remove("no-print");
    area.innerHTML = "";
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
}

function patchListTableHtml(rows) {
  const M = window.dokuRackModel;
  if (!rows.length) return `<p class="muted">Noch keine Kabel.</p>`;
  return `<div class="table-scroll"><table class="data-table patch-list-table"><thead><tr><th>Dose</th><th>Patchfeld</th><th>Aktives Gerät</th><th>Zweck</th><th>Weg</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${escapeHtml(r.outlet || "—")}</td><td>${escapeHtml(r.panels && r.panels.length ? r.panels.map((x) => x.text).join(" ↔ ") : "—")}</td><td>${escapeHtml(r.actives && r.actives.length ? r.actives.map((x) => x.text).join(" ↔ ") : "—")}</td><td>${r.purpose ? `${M.PURPOSE_MARKS[r.purpose]} ${escapeHtml(M.PURPOSE_LABELS[r.purpose])}` : "—"}</td><td class="patch-list-path">${escapeHtml(r.path)}</td></tr>`).join("")}
  </tbody></table></div>`;
}

// Patchliste je Schrank oder Raum: eine Zeile je Weg, sortierbar nach Patchfeld oder Switch, druckbar.
function openPatchListDialog({ rackIds, title }) {
  const g = patchUi.graph;
  if (!g) return;
  let sort = "patchfeld";
  const render = () => {
    const rows = window.dokuRackPatch.patchRows(g, rackIds, sort);
    openDialog(`
      <h2>Patchliste: ${escapeHtml(title)}</h2>
      <div class="cluster patch-list-tools">
        <div class="segmented" role="group" aria-label="Sortieren nach">
          <button type="button" class="seg-btn${sort === "patchfeld" ? " is-active" : ""}" aria-pressed="${sort === "patchfeld"}" data-sort="patchfeld">nach Patchfeld</button>
          <button type="button" class="seg-btn${sort === "switch" ? " is-active" : ""}" aria-pressed="${sort === "switch"}" data-sort="switch">nach Switch</button>
        </div>
        <span class="muted">${rows.length} ${rows.length === 1 ? "Weg" : "Wege"}</span>
      </div>
      ${patchListTableHtml(rows)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="pl-close">Schließen</button>
        <a class="btn btn-ghost" href="${escapeHtml(window.stack.url("labels"))}">Kabel-Etikett in ${escapeHtml(window.stack.appName("labels"))}</a>
        <button type="button" class="btn btn-secondary" id="pl-labels">Kabel-Beschriftung drucken</button>
        <button type="button" class="btn btn-primary" id="pl-print">Drucken</button>
      </div>`, { wide: true });
    dialogContent.querySelectorAll("[data-sort]").forEach((b) => b.addEventListener("click", () => {
      sort = b.dataset.sort;
      render();
      dialogContent.querySelector(`[data-sort="${sort}"]`)?.focus();
    }));
    document.getElementById("pl-close").addEventListener("click", closeDialog);
    document.getElementById("pl-print").addEventListener("click", () => {
      const today = new Date().toLocaleDateString("de-DE");
      patchPrint(`<div class="rack-sheet patch-sheet"><header class="rs-head"><div><h1>Patchliste: ${escapeHtml(title)}</h1><p>Sortiert ${sort === "switch" ? "nach Switch" : "nach Patchfeld"} · Stand ${today}</p></div></header>${patchListTableHtml(rows)}</div>`);
    });
    document.getElementById("pl-labels").addEventListener("click", () => printPatchCableLabels({ rackIds, title }));
  };
  render();
}

// Beschriftung je Kabel, beide Enden, kurz und schwarz-weiß. Für Etikettendrucker: Verweis auf labels (Kabel-Etikett).
function printPatchCableLabels({ rackIds, title }) {
  const g = patchUi.graph;
  if (!g) return;
  const wanted = new Set(rackIds);
  const connIds = [...g.conns.values()]
    .filter((c) => [c.port_a_id, c.port_b_id].some((p) => wanted.has((g.ports.get(p) || { device: {} }).device.rack_id)))
    .map((c) => c.id);
  const rows = window.dokuRackPatch.labelRows(g, connIds);
  const cell = (end, extra) => `<div class="pl-label"><strong>${escapeHtml(end.here)}</strong><span>→ ${escapeHtml(end.there)}</span>${extra ? `<small>${escapeHtml(extra)}</small>` : ""}</div>`;
  patchPrint(`<div class="rack-sheet patch-sheet"><header class="rs-head"><div><h1>Kabel-Beschriftung: ${escapeHtml(title)}</h1>
    <p>${rows.length} Kabel, je zwei Schilder (beide Enden). Für Etikettendrucker gibt es in ${escapeHtml(window.stack.appName("labels"))} das Kabel-Etikett.</p></div></header>
    <div class="pl-labels">${rows.map((r) => `<div class="pl-pair">${cell(r.endA, r.extra)}${cell(r.endB, r.extra)}</div>`).join("")}</div></div>`);
}

// Dosenliste je Kunde: suchbar, druckbar, CSV.
function openPatchOutletListDialog(customerId, customerName) {
  const g = patchUi.graph;
  if (!g) return;
  const P = window.dokuRackPatch;
  const all = (patchUi.data.outlets || [])
    .filter((o) => !o.peer_port_id)
    .map((o) => {
      const hit = g.ports.get(o.port_id);
      const rack = hit ? g.racks.get(hit.device.rack_id) : null;
      return { o, hit, rack, path: P.pathText(g, P.tracePath(g, o.port_id)) };
    })
    .sort((x, y) => x.o.label.localeCompare(y.o.label, "de", { numeric: true }));
  const rowsHtml = (list) => list.length
    ? `<div class="table-scroll"><table class="data-table"><thead><tr><th>Dose</th><th>Raum/Ort</th><th>Standort</th><th>Patchfeld-Port</th><th>Schrank</th><th>Weg</th></tr></thead><tbody>
      ${list.map((r) => `<tr><td>${escapeHtml(r.o.label)}</td><td>${escapeHtml(r.o.room)}</td><td>${escapeHtml(r.o.location_name || "")}</td><td>${r.hit ? `<a href="#/schrank/${r.hit.device.rack_id}?weg=${r.o.port_id}">${escapeHtml(P.hopPortText(g, r.o.port_id))}</a>` : "—"}</td><td>${escapeHtml(r.rack ? r.rack.name : "")}</td><td class="patch-list-path">${escapeHtml(r.path)}</td></tr>`).join("")}
    </tbody></table></div>`
    : `<p class="muted">Keine passenden Dosen.</p>`;
  openDialog(`
    <h2>Dosenliste${customerName ? `: ${escapeHtml(customerName)}` : ""}</h2>
    ${all.length ? `<label class="field"><span>Suchen</span><input type="search" id="ol-q" placeholder="Dose, Raum, Patchfeld …"></label>` : `<p class="muted">Noch keine Dosen eingetragen. Dosen kommen über „Dosen und Rückseite …“ im Menü eines Patchfelds dazu.</p>`}
    <div id="ol-rows">${all.length ? rowsHtml(all) : ""}</div>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="ol-close">Schließen</button>
      ${all.length && can("doku.export") ? `<button type="button" class="btn btn-secondary" id="ol-csv">CSV herunterladen</button>` : ""}${all.length ? `<button type="button" class="btn btn-primary" id="ol-print">Drucken</button>` : ""}
    </div>`, { wide: true });
  let shown = all;
  document.getElementById("ol-q")?.addEventListener("input", (ev) => {
    const q = ev.target.value.trim().toLowerCase();
    shown = !q ? all : all.filter((r) => [r.o.label, r.o.room, r.o.location_name, r.rack && r.rack.name, r.path, r.o.note].join(" ").toLowerCase().includes(q));
    document.getElementById("ol-rows").innerHTML = rowsHtml(shown);
  });
  document.getElementById("ol-close").addEventListener("click", closeDialog);
  document.getElementById("ol-csv")?.addEventListener("click", () => downloadFile(`/api/customers/${customerId}/outlets.csv`));
  document.getElementById("ol-print")?.addEventListener("click", () =>
    patchPrint(`<div class="rack-sheet patch-sheet"><header class="rs-head"><div><h1>Dosenliste${customerName ? `: ${escapeHtml(customerName)}` : ""}</h1><p>${shown.length} Dosen · Stand ${new Date().toLocaleDateString("de-DE")}</p></div></header>${rowsHtml(shown)}</div>`)
  );
}
