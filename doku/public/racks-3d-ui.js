// racks-3d-ui.js — Oberfläche der 3D-Schrankansicht (Schrank Stufe 3, 2026-12-19).
//
// Klassisches Skript im globalen Bereich der App; app-racks.js ruft es auf, wenn der Reiter „3D" gewählt
// ist (Adresse #/schrank/<id>?seite=3d[&blick=front|rear|side|top]). Die Szene (three.js, ES-Modul) wird
// erst hier per dynamischem import() geladen — wer nur in 2D arbeitet, lädt sie nie.
//
// 3D ist eine Ansicht derselben Daten: bearbeitet wird in 2D. Alles, was die Szene zeigt, steht auch in
// der Geräteliste und der Kabelliste daneben (Tastatur, Screenreader); die Legende ist dieselbe wie in
// 2D (rackCableLegendHtml, gemeinsamer Zustand rackHiddenPurposes). Fehlt WebGL, erscheint ein Hinweis,
// die Listen und die 2D-Ansicht bleiben.
//
// Rechenteil: racks-3d-layout.js (window.dokuRack3dLayout), Szene: racks-3d.js.

let rack3dHandle = null; // geöffnete Szene (oder null)
let rack3dToken = 0; // erhöht bei jedem Öffnen/Schließen: verspätete Antworten erkennen
let rack3dModule = null; // geladenes Modul (nur nach Erfolg gemerkt)
let rack3dSelection = null; // { type: "device"|"cable", id }
let rack3dViewKey = "iso";
let rack3dFitRackId = null; // Schrank, für den rack3dFit gilt
let rack3dFit = null; // null = automatisch (bestückter Bereich, wenn er deutlich kleiner ist als der Schrank), sonst "focus" | "all"

// Szene schließen und alle Ressourcen freigeben. Aufruf vor jedem Neuzeichnen und beim Verlassen.
function rack3dClose() {
  rack3dToken++;
  if (rack3dHandle) {
    try {
      rack3dHandle.dispose();
    } catch (err) {
      console.error("3D-Ansicht schließen:", err);
    }
    rack3dHandle = null;
  }
}

function rack3dViewFrom(value) {
  return window.dokuRack3dLayout.VIEWS.some((v) => v.key === value) ? value : "iso";
}

function rack3dHash(rack) {
  return `#/schrank/${rack.id}?seite=3d${rack3dViewKey !== "iso" ? `&blick=${rack3dViewKey}` : ""}`;
}

function rack3dViewButtonsHtml() {
  return window.dokuRack3dLayout.VIEWS.map(
    (v, i) =>
      `<button type="button" class="seg-btn${rack3dViewKey === v.key ? " is-active" : ""}" aria-pressed="${rack3dViewKey === v.key}" data-rack3d-view="${v.key}" title="Taste ${i + 1}">${v.label}</button>`
  ).join("");
}

// Ausschnitt: bestückter Bereich oder ganzer Schrank. Immer da, wo der Ausschnitt etwas bewirkt (Höhe oder Tiefe kleiner);
// als Vorgabe gilt der Bereich nur, wenn er deutlich kleiner ist als der Schrank (focus.useful).
function rack3dFitButtonsHtml(scene) {
  if (!scene.focus || !scene.focus.effective) return "";
  const fit = rack3dFit || (scene.focus.useful ? "focus" : "all");
  const btn = (key, label, title) =>
    `<button type="button" class="seg-btn${fit === key ? " is-active" : ""}" aria-pressed="${fit === key}" data-rack3d-fit="${key}" title="${title}">${label}</button>`;
  return `<div class="segmented" role="group" aria-label="Ausschnitt">${btn("focus", "Bestückter Bereich", "Auf die belegten HE einpassen")}${btn("all", "Ganzer Schrank", "Den ganzen Schrank zeigen")}</div>`;
}

function rack3dDeviceListHtml(items) {
  if (!items.length) return `<p class="muted">Noch keine Geräte im Schrank.</p>`;
  return `<ul class="rack-3d-list">${items
    .map(
      (it) => `<li><button type="button" class="rack-3d-item" data-rack3d-device="${it.id}" aria-pressed="false" title="${escapeHtml(it.summary)}">
        <span class="rack-3d-item-name">${escapeHtml(it.name)}</span><span class="muted">${escapeHtml(it.meta)}</span></button></li>`
    )
    .join("")}</ul>`;
}

// Kabelliste für 3D: wie in 2D (rackCableListHtml), aber ein Klick wählt das Kabel in der Szene aus.
function rack3dCableListHtml(devices, connections) {
  const rows = window.dokuRackCables.cableRows(devices, connections, rackPeerFor);
  if (!rows.length) return `<p class="muted">Noch keine Verbindungen.</p>`;
  const M = window.dokuRackModel;
  return `<div class="rack-cable-rows">${rows
    .map(
      (r) => `<button type="button" class="rack-cable-row" data-rack3d-cable="${r.id}" aria-pressed="false" aria-label="${escapeHtml(window.dokuRack3dLayout.cableSummary(r))}">
        <span class="rack-cable-badge ${window.dokuRackCables.purposeClass(r.purpose)}" title="${escapeHtml(r.purposeLabel)}">${M.PURPOSE_MARKS[r.purpose]}</span>
        <span class="rack-cable-ends">${escapeHtml(r.from.text)} → ${escapeHtml(r.to.text)}${r.length ? ` <span class="muted">· ${escapeHtml(r.length)}</span>` : ""}</span>
      </button>`
    )
    .join("")}</div>`;
}

// Der ganze 3D-Bereich (statt Schrankansicht und Seitenleiste von 2D).
function rack3dPanelHtml(rack, devices, connections) {
  const Lay = window.dokuRack3dLayout;
  if (rack3dFitRackId !== rack.id) {
    rack3dFitRackId = rack.id;
    rack3dFit = null;
  }
  const scene = Lay.buildScene(rack, devices, connections);
  const items = Lay.deviceList(devices, scene.boxes, TYPE_LABELS);
  const depthNote = rack.depth_mm
    ? ""
    : `<p class="hint">Die Tiefe des Schranks ist nicht eingetragen: die Ansicht rechnet mit ${Lay.DEFAULT_RACK_DEPTH_MM} mm. Unter „Schrank bearbeiten“ lässt sie sich angeben.</p>`;
  return `<section class="rack-3d no-print" id="rack-3d" aria-label="3D-Ansicht des Schranks">
    <div class="rack-3d-bar">
      <div class="segmented" role="group" aria-label="Blickrichtung">${rack3dViewButtonsHtml()}</div>
      ${rack3dFitButtonsHtml(scene)}
      <p class="hint rack-3d-keys" id="rack-3d-keys">Ziehen dreht, Mausrad zoomt, Ziehen mit rechter Taste verschiebt. Mit Tastatur: Szene fokussieren, dann Pfeiltasten drehen, + und − zoomen, 1 bis 5 wählen die Blickrichtung.</p>
    </div>
    <div class="rack-3d-notice" id="rack-3d-notice"></div>
    <div class="rack-3d-layout">
      <div class="rack-3d-stage" id="rack-3d-stage" tabindex="0" role="group" aria-label="3D-Schrank, Steuerung mit der Tastatur" aria-describedby="rack-3d-keys">
        <p class="rack-3d-loading muted" id="rack-3d-loading" role="status">Lädt 3D-Ansicht …</p>
      </div>
      <div class="device-summary rack-3d-side">
        <h2>Geräte</h2>
        ${rack3dDeviceListHtml(items)}
        <h2>Kabel</h2>
        ${rack3dCableListHtml(devices, connections)}
      </div>
    </div>
    <div class="rack-3d-info" id="rack-3d-info" role="status" aria-live="polite"></div>
    ${depthNote}
  </section>`;
}

// Auswahlleiste: Name und Kurzinfo, dazu „In 2D öffnen".
function rack3dInfoHtml(sel, rack, devices, connections) {
  if (!sel) return `<p class="muted">Klicke ein Gerät oder ein Kabel in der Szene an — oder wähle es in der Liste.</p>`;
  const Lay = window.dokuRack3dLayout;
  const M = window.dokuRackModel;
  if (sel.type === "device") {
    const d = devices.find((x) => x.id === sel.id);
    if (!d) return "";
    const box = Lay.buildScene(rack, [d], []).boxes[0];
    return `<div class="rack-3d-info-text"><strong>${escapeHtml(d.name)}</strong> <span class="muted">${escapeHtml(Lay.deviceSummary(d, box, TYPE_LABELS))}</span></div>
      ${typeof patchRearInfoHtml === "function" ? patchRearInfoHtml(d) : ""}
      <div class="cluster"><button type="button" class="btn btn-secondary btn-sm" data-rack3d-act="to2d">In 2D öffnen</button>
      <button type="button" class="btn btn-ghost btn-sm" data-rack3d-act="clear">Auswahl aufheben</button></div>`;
  }
  const row = window.dokuRackCables.cableRows(devices, connections, rackPeerFor).find((r) => r.id === sel.id);
  if (!row) return "";
  return `<div class="rack-3d-info-text"><span class="rack-cable-badge ${window.dokuRackCables.purposeClass(row.purpose)}" title="${escapeHtml(row.purposeLabel)}">${M.PURPOSE_MARKS[row.purpose]}</span>
      <strong>${escapeHtml(row.purposeLabel)}</strong> <span class="muted">${escapeHtml(row.from.text)} → ${escapeHtml(row.to.text)}${row.length ? ` · ${escapeHtml(row.length)}` : ""}${row.cableType ? ` · ${escapeHtml(row.cableType)}` : ""}${row.vlan ? ` · ${escapeHtml(row.vlan)}` : ""}</span></div>
      <div class="cluster"><button type="button" class="btn btn-secondary btn-sm" data-rack3d-act="to2d">In 2D öffnen</button>
      <button type="button" class="btn btn-ghost btn-sm" data-rack3d-act="open">Verbindung ansehen</button>
      <button type="button" class="btn btn-ghost btn-sm" data-rack3d-act="clear">Auswahl aufheben</button></div>`;
}

// Hinweis über die gemeinsame Hinweisleiste (hint-bar): Grund, Ausweg.
function rack3dNoticeHtml(reason) {
  return `<div class="hint-bar st-warn" role="status"><span class="hint-bar-text"><strong><span aria-hidden="true">!</span> Die 3D-Ansicht ist hier nicht verfügbar</strong> — ${escapeHtml(reason)} Die 2D-Ansicht, die Geräteliste und die Kabelliste zeigen dieselben Daten.</span>
    <button type="button" class="btn btn-secondary btn-sm" data-rack3d-act="to2d-view">Zur 2D-Ansicht</button></div>`;
}

// Legende wie in 2D: gemeinsamer Zustand rackHiddenPurposes; nach dem Umschalten Zustand der Knöpfe nachziehen.
function rack3dSyncLegend(container) {
  const M = window.dokuRackModel;
  container.querySelectorAll("[data-cable-purpose]").forEach((btn) => {
    const hidden = rackHiddenPurposes.has(btn.dataset.cablePurpose);
    btn.setAttribute("aria-pressed", String(!hidden));
    btn.title = `${hidden ? "Einblenden" : "Ausblenden"}: ${M.PURPOSE_LABELS[btn.dataset.cablePurpose]}`;
  });
}

// Verdrahten: Ansichtsknöpfe, Legende, Listen, Auswahlleiste; lädt die Szene. `actions`:
//   onTo2d(sel)         — „In 2D öffnen"
//   onOpenConnection(id) — Verbindung ansehen (2D-Dialog)
async function wireRack3d(container, rack, devices, connections, actions) {
  const stage = container.querySelector("#rack-3d-stage");
  if (!stage) return;
  const info = container.querySelector("#rack-3d-info");
  const notice = container.querySelector("#rack-3d-notice");
  const token = ++rack3dToken;

  const showSelection = () => {
    info.innerHTML = rack3dInfoHtml(rack3dSelection, rack, devices, connections);
    container.querySelectorAll("[data-rack3d-device]").forEach((b) => {
      const on = !!rack3dSelection && rack3dSelection.type === "device" && String(rack3dSelection.id) === b.dataset.rack3dDevice;
      b.setAttribute("aria-pressed", String(on));
    });
    container.querySelectorAll("[data-rack3d-cable]").forEach((b) => {
      const on = !!rack3dSelection && rack3dSelection.type === "cable" && String(rack3dSelection.id) === b.dataset.rack3dCable;
      b.setAttribute("aria-pressed", String(on));
    });
    info.querySelector('[data-rack3d-act="to2d"]')?.addEventListener("click", () => actions.onTo2d(rack3dSelection));
    info.querySelector('[data-rack3d-act="open"]')?.addEventListener("click", () => actions.onOpenConnection(rack3dSelection.id));
    info.querySelector('[data-rack3d-act="clear"]')?.addEventListener("click", () => select(null, { focus: true }));
  };
  // Auswahl aus Liste, Szene oder Leiste: eine Stelle für alle.
  const select = (sel, { fromScene = false, focus = false } = {}) => {
    rack3dSelection = sel;
    if (!fromScene && rack3dHandle) rack3dHandle.select(sel);
    showSelection();
    if (focus) stage.focus();
  };

  container.querySelectorAll("[data-rack3d-device]").forEach((b) => b.addEventListener("click", () => select({ type: "device", id: Number(b.dataset.rack3dDevice) })));
  container.querySelectorAll("[data-rack3d-cable]").forEach((b) => b.addEventListener("click", () => select({ type: "cable", id: Number(b.dataset.rack3dCable) })));
  container.querySelectorAll("[data-rack3d-view]").forEach((b) =>
    b.addEventListener("click", () => {
      if (rack3dHandle) rack3dHandle.setView(b.dataset.rack3dView);
      else setViewButtons(b.dataset.rack3dView);
    })
  );
  const setViewButtons = (key) => {
    rack3dViewKey = key;
    container.querySelectorAll("[data-rack3d-view]").forEach((b) => {
      const on = b.dataset.rack3dView === key;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    if (window.location.hash.startsWith(`#/schrank/${rack.id}?seite=3d`)) history.replaceState(null, "", rack3dHash(rack));
  };
  container.querySelectorAll("[data-rack3d-fit]").forEach((b) =>
    b.addEventListener("click", () => {
      rack3dFit = b.dataset.rack3dFit === "all" ? "all" : "focus";
      container.querySelectorAll("[data-rack3d-fit]").forEach((x) => {
        const on = x.dataset.rack3dFit === rack3dFit;
        x.classList.toggle("is-active", on);
        x.setAttribute("aria-pressed", String(on));
      });
      if (rack3dHandle) rack3dHandle.setFit(rack3dFit);
    })
  );
  container.querySelectorAll("[data-cable-purpose]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const p = btn.dataset.cablePurpose;
      if (rackHiddenPurposes.has(p)) rackHiddenPurposes.delete(p);
      else rackHiddenPurposes.add(p);
      rack3dSyncLegend(container);
      if (rack3dHandle) rack3dHandle.setHidden(rackHiddenPurposes);
    })
  );
  rack3dSyncLegend(container);
  // Auswahl, die es nicht mehr gibt (Gerät oder Verbindung gelöscht), verfällt.
  if (rack3dSelection) {
    const ok = rack3dSelection.type === "device" ? devices.some((d) => d.id === rack3dSelection.id) : connections.some((c) => c.id === rack3dSelection.id);
    if (!ok) rack3dSelection = null;
  }
  showSelection();

  const fail = (reason) => {
    if (token !== rack3dToken) return;
    stage.hidden = true;
    // Ohne Szene sind Blickrichtungen und Steuerhinweis sinnlos.
    container.querySelector(".rack-3d-bar")?.setAttribute("hidden", "");
    notice.innerHTML = rack3dNoticeHtml(reason);
    notice.querySelector('[data-rack3d-act="to2d-view"]')?.addEventListener("click", () => actions.onTo2dView());
  };
  try {
    const mod = rack3dModule || (await import("/racks-3d.js?v=__BUILD__"));
    if (token !== rack3dToken) return; // inzwischen weitergeklickt oder neu gezeichnet
    rack3dModule = mod;
    if (!mod.webglAvailable(document)) {
      fail("Dein Browser oder Rechner stellt keine WebGL-2-Grafik bereit.");
      return;
    }
    container.querySelector("#rack-3d-loading")?.remove();
    const handle = mod.open3d(
      stage,
      { rack, devices, connections, hidden: rackHiddenPurposes, selection: rack3dSelection, view: rack3dViewKey, fit: rack3dFit },
      {
        onSelect: (sel) => select(sel, { fromScene: true }),
        onView: setViewButtons,
        onError: (msg) => {
          rack3dNoticeShow(notice, msg);
        },
      }
    );
    if (token !== rack3dToken) {
      handle.dispose();
      return;
    }
    rack3dHandle = handle;
    // Gezeigter Weg (racks-patch-ui.js): alle seine Kabel hervorheben, solange kein Gerät gewählt ist.
    const way = patchPathFor(patchUi.pathPortId);
    if (way && way.path.connIds.length && (!rack3dSelection || rack3dSelection.type === "cable")) handle.select({ type: "path", ids: way.path.connIds });
  } catch (err) {
    console.error("3D-Ansicht:", err);
    if (!rack3dModule) fail("Die 3D-Dateien konnten nicht geladen werden.");
    else fail("Die Szene konnte nicht aufgebaut werden.");
  }
}

function rack3dNoticeShow(notice, reason) {
  notice.innerHTML = `<div class="hint-bar st-warn" role="status"><span class="hint-bar-text"><strong><span aria-hidden="true">!</span> 3D-Ansicht gestört</strong> — ${escapeHtml(reason)}</span></div>`;
}
