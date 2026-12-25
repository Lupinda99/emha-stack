// racks-patch-mobile-ui.js — Patchen am Handy (2026-12-22): unter 640 px zeigt der Patch-Modus der Schrankansicht
// Listen statt der Zeichnung. Die Zeichnung wird dort auf rund 40 % verkleinert, Anschlüsse sind dann wenige Pixel
// groß und tragen keine Nummer mehr — zum Nachschlagen und Stecken am Schrank taugt das nicht.
//
// Zwei Bildschirme unter derselben Adresse wie am Rechner (#/schrank/<id>?modus=patchen, auch mit ?neben=…):
//   1. Geräte des Schranks (bei mehreren nebeneinander je Schrank), von oben nach unten, mit „n/m belegt“
//   2. Anschlüsse eines Geräts als Zeilen (mindestens 48 px hoch): Nummer, Zustand als Zeichen UND Wort, Beschriftung,
//      Gegenstelle und ganzer Weg
// Gesteckt, getrennt und umgesteckt wird über dieselben Funktionen wie am Rechner (racks-patch-ui.js: patchClick,
// patchShowConnection, patchRun, patchUndo) — also mit denselben Prüfungen, Rechten und demselben „Rückgängig“.
// Reihe patchen, Viele Kabel und Drucken bleiben am Rechner; „Dose anschließen“ (racks-plug-ui.js) gibt es auch hier.
//
// Klassisches Skript; Zeilen kommen aus racks-patch-mobile.js (window.dokuRackPatchMobile). Über 640 px wird nichts
// davon gezeichnet (app-racks.js renderRackView und racks-pair-ui.js drawRackPair verzweigen nur bei schmalem Bildschirm).

const patchMobile = {
  rackKey: "", // gezeigte Schränke: wechselt die Auswahl, beginnt die Liste von vorn
  deviceId: null, // null = Geräteliste
  filter: "alle",
  startKey: "", // racks-patch-mobile.js startKey: erkennt einen neu begonnenen Schritt
  defaultsOpen: false,
};

const PATCH_MOBILE_QUERY = "(max-width: 640px)";
const patchMobileNarrow = () => !!(window.matchMedia && window.matchMedia(PATCH_MOBILE_QUERY).matches);

const PATCH_MOBILE_WORDS = { frei: "frei", belegt: "belegt", gewaehlt: "ausgewählt", passend: "frei, passt", hinweis: "frei, mit Hinweis", unpassend: "passt nicht" };

// `brief` (Anschlussliste): ohne den Erklärsatz — dort sollen die Anschlüsse im ersten Bildschirm stehen.
// Der Name des eigenen Schranks fällt aus den Meldungen heraus („Schrank › Gerät, Port“ → „Gerät, Port“): er steht
// schon im Seitenkopf und füllte am Handy sonst zwei Zeilen.
function patchMobileStatusHtml(brief, rackName) {
  const PM = window.dokuRackPatchMobile;
  const short = (text) => PM.withoutRack(text, rackName);
  const cancel = ` <button type="button" class="btn btn-ghost btn-sm" data-patch-cancel>Abbrechen</button>`;
  if (patchUi.moving) return `Umstecken: <strong>${escapeHtml(short(patchUi.moving.text))}</strong> – jetzt das neue Ziel wählen: Gerät antippen, dann einen freien Anschluss.${cancel}`;
  if (patchUi.pending) return `Startpunkt: <strong>${escapeHtml(short(patchUi.pending.text))}</strong> – jetzt das Ziel wählen: Gerät antippen, dann einen freien Anschluss.${cancel}`;
  const status = short(PM.statusForTouch(patchUi.status));
  if (status) return escapeHtml(status);
  if (brief) return "";
  if (patchUi.plan) return "Nur planen ist an: Gerät antippen, dann einen freien Anschluss, danach das Ziel. Das Kabel ist geplant, abgehakt wird vor Ort.";
  return meState.canWrite
    ? "Gerät antippen, dann einen freien Anschluss – danach das Ziel. Ein belegter Anschluss zeigt Gegenstelle und Weg."
    : "Gerät antippen: Anschlüsse mit Nummer, Zustand und Weg.";
}

// Vorgaben für neue Kabel (dieselben wie „Nächstes Kabel“ am Rechner, gemerkt in patchDefaults).
function patchMobileDefaultsHtml() {
  if (!meState.canWrite) return "";
  const M = window.dokuRackModel;
  const P = window.dokuRackPatch;
  const d = patchDefaults();
  const opt = (v, label, sel) => `<option value="${escapeHtml(v)}"${v === sel ? " selected" : ""}>${escapeHtml(label)}</option>`;
  return `<details class="fold is-plain patch-m-defaults" data-pm-defaults${patchMobile.defaultsOpen ? " open" : ""}>
    <summary>Vorgaben für neue Kabel${patchUi.plan ? ` <span class="fold-count">nur planen</span>` : ""}</summary>
    <div class="form-grid patch-m-fields">
      <label class="field"><span>Zweck</span><select data-patch-default="purpose">${M.CABLE_PURPOSES.map((p) => opt(p, M.PURPOSE_LABELS[p], d.purpose)).join("")}</select></label>
      <label class="field"><span>Farbe</span><select data-patch-default="cable_color">${opt("", "—", d.cable_color)}${P.COLORS.map((c) => opt(c.id, c.label, d.cable_color)).join("")}</select></label>
      <label class="field"><span>Kabelart</span><select data-patch-default="cable_type">${opt("", "—", d.cable_type)}${CABLE_TYPES.map((t) => opt(t, t, d.cable_type)).join("")}</select></label>
      <label class="field"><span>Länge</span><select data-patch-default="length">${opt("auto", "aus der Lage schätzen", d.length)}${opt("none", "ohne Angabe", d.length)}${PATCH_LENGTHS.map((cm) => opt(String(cm), window.dokuRackCables.lengthText(cm), d.length)).join("")}</select></label>
    </div>
    <div class="cluster">${patchPlanSwitchHtml()}<button type="button" class="btn btn-ghost" data-patch-numbers>${patchNextNo() ? `Nächste Nummer: ${escapeHtml(patchNextNo())}` : "Kabel nummerieren …"}</button></div>
  </details>`;
}

function patchMobileDeviceRowHtml(row) {
  const sub = [row.planned ? "nur geplant" : "", row.place, row.rear ? "hinten" : ""].filter(Boolean).join(" · ");
  return `<li><button type="button" class="patch-m-row" data-pm-device="${row.id}">
      <span class="patch-m-main"><span class="patch-m-name">${escapeHtml(row.name)}</span>${sub ? `<span class="patch-m-sub">${escapeHtml(sub)}</span>` : ""}</span>
      <span class="patch-m-count">${row.busy}/${row.total} belegt</span>
      <span class="patch-m-go" aria-hidden="true">›</span>
    </button></li>`;
}

function patchMobileDevicesHtml(racks) {
  const PM = window.dokuRackPatchMobile;
  const g = patchUi.graph;
  const picking = !!(patchUi.pending || patchUi.moving);
  const many = racks.length > 1;
  // Andere Schränke nur, solange ein Ziel gesucht wird — sonst bleibt die Liste so kurz wie die gezeigten Schränke.
  const others = picking ? PM.otherRacks(g, racks[0].id).filter((o) => !racks.some((r) => r.id === o.id)) : [];
  const own = racks
    .map((r) => {
      const rows = PM.deviceRows(g, r.id);
      return `${many ? `<h3 class="patch-pick-head">${escapeHtml(r.name)}</h3>` : ""}
        ${rows.length ? `<ul class="patch-m-list">${rows.map(patchMobileDeviceRowHtml).join("")}</ul>` : `<p class="muted">In diesem Schrank hat kein Gerät Anschlüsse.</p>`}`;
    })
    .join("");
  // Das Ziel kann auch draußen stehen (racks-outside-ui.js); beim Umstecken bleibt das andere Ende, wo es ist.
  const outside = patchUi.pending && rackOutsideAllowed(patchUi.pending.portId)
    ? `<ul class="patch-m-list"><li><button type="button" class="patch-m-row" data-rack-outside>
      <span class="patch-m-main"><span class="patch-m-name">Gerät außerhalb des Schranks …</span><span class="patch-m-sub">PC, Drucker, Kamera: Kabel geht direkt dorthin</span></span>
      <span class="patch-m-go" aria-hidden="true">›</span></button></li></ul>`
    : "";
  return `<h2 class="patch-m-h" tabindex="-1" data-pm-focus>${picking ? "Ziel: Gerät wählen" : many ? "Geräte" : "Geräte in diesem Schrank"}</h2>
    ${outside}${own}
    ${others
      .map(
        (r) => `<details class="fold is-plain patch-m-other">
      <summary>${/schrank/i.test(r.name) ? "" : "Schrank "}${escapeHtml(r.name)} <span class="fold-count">${r.devices.length} ${r.devices.length === 1 ? "Gerät" : "Geräte"}</span></summary>
      <ul class="patch-m-list">${r.devices.map(patchMobileDeviceRowHtml).join("")}</ul>
    </details>`
      )
      .join("")}`;
}

function patchMobilePortRowHtml(row, dev, pathIds) {
  const st = patchPortState(row.id);
  const word = (st.state === "frei" && row.mark) || (row.planned && st.state === "belegt" ? "geplant" : "") || PATCH_MOBILE_WORDS[st.state] || st.state;
  // Zweite Zeile: was am Anschluss hängt. Belegt → der ganze Weg; frei mit Dose/Strecke hinten → das; dazu die Beschriftung.
  const lines = [];
  // Bei benannten Anschlüssen (Herstellermodell) ist die Beschriftung oft der Name selbst — nicht doppelt zeigen.
  if (row.label && row.label !== row.name) lines.push(row.label);
  if (row.busy) lines.push(`${row.no ? `Nr. ${row.no} · ` : ""}${(row.path && row.path.includes("→") ? row.path : `→ ${row.peer}`).replace(/ \(geplant\)$/, "")}`);
  else if (row.rear) lines.push(`hinten: ${row.rear}`);
  // Grund der Markierung; während ein Ziel gesucht wird, nennt ihn schon die Zeile darunter.
  if (row.markText && (row.busy || st.state === "frei") && row.markText !== word) lines.push(row.busy ? row.markText : row.markText.replace(/^\w+: /, ""));
  if (st.state === "unpassend" || st.state === "hinweis") lines.push(st.word.replace(/^passt (nicht|mit Hinweis): /, ""));
  if (pathIds.has(row.id)) lines.push("liegt auf dem gezeigten Weg");
  if (rackPortInUse(row.id)) lines.push("! am Switch aktiv, aber kein Kabel eingetragen");
  const aria = `${row.display} — ${st.word}${row.rear ? ` · hinten: ${row.rear}` : ""}${pathIds.has(row.id) ? " · liegt auf dem gezeigten Weg" : ""}`;
  const inner = `<span class="patch-m-nr">${escapeHtml(row.name)}</span>
      <span class="patch-m-main">
        <span class="patch-m-state">${st.state === "frei" ? rackMarkHtml(row.mark, "is-key") : `<span class="patch-key pt pt-${st.state}${row.planned ? " is-planned" : ""}" aria-hidden="true"></span> `}${escapeHtml(word)}</span>
        ${lines.map((l) => `<span class="patch-m-sub">${escapeHtml(l)}</span>`).join("")}
      </span>`;
  const onPath = pathIds.has(row.id);
  const cls = `patch-m-row is-port is-${st.state}${onPath ? " is-path" : ""}`;
  // Lesende können einen freien Anschluss nur ansehen: keine Schaltfläche, die nichts tut (der Text der Zeile sagt alles).
  if (!meState.canWrite && !row.busy) return `<li><div class="${cls} is-static">${inner}</div></li>`;
  return `<li><button type="button" class="${cls}" data-pm-port="${row.id}" aria-label="${escapeHtml(aria)}">${inner}
      <span class="patch-m-go" aria-hidden="true">›</span></button></li>`;
}

function patchMobilePortsHtml(dev) {
  const PM = window.dokuRackPatchMobile;
  const g = patchUi.graph;
  const rows = PM.portRows(g, dev.id, patchMobile.filter);
  const way = patchPathFor(patchUi.pathPortId);
  const pathIds = new Set(way ? way.path.hops.filter((h) => h.type === "port").map((h) => h.portId) : []);
  const rack = g.racks.get(dev.rack_id);
  // Der Schrank steht dabei, wenn mehrere gezeigt werden oder das Gerät in einem anderen steckt.
  const { rackIds } = patchUi.ctx;
  const nameRack = rackIds.length > 1 || dev.rack_id !== rackIds[0];
  const seg = (id, label) =>
    `<button type="button" class="seg-btn${patchMobile.filter === id ? " is-active" : ""}" aria-pressed="${patchMobile.filter === id}" data-pm-filter="${id}">${label} <span class="chip-count">${rows.counts[id]}</span></button>`;
  const list = (items) => `<ul class="patch-m-list">${items.map((r) => patchMobilePortRowHtml(r, dev, pathIds)).join("")}</ul>`;
  const none = !rows.data.length && !rows.power.length;
  return `<div class="patch-m-devhead">
      <button type="button" class="btn btn-ghost" data-pm-back><span aria-hidden="true">‹</span> Geräte</button>
      <h2 class="patch-m-h" tabindex="-1" data-pm-focus>${escapeHtml(dev.name)}</h2>
      ${nameRack && rack ? `<p class="muted text-sm patch-m-foreign">in Schrank ${escapeHtml(rack.name)}</p>` : ""}
      ${meState.canWrite && dev.ports.length ? `<div class="cluster patch-m-rear">${dev.type === "patchpanel" ? `<button type="button" class="btn btn-secondary btn-sm" data-pm-outlets="${dev.id}">Dosen und Rückseite …</button>` : ""}<button type="button" class="btn btn-secondary btn-sm" data-pm-marks="${dev.id}">Markieren …</button></div>` : ""}
    </div>
    <div class="segmented patch-m-filter" role="group" aria-label="Anschlüsse filtern">${seg("alle", "Alle")}${seg("frei", "Frei")}${seg("belegt", "Belegt")}</div>
    ${none ? `<p class="muted">${patchMobile.filter === "frei" ? "Kein freier Anschluss an diesem Gerät." : patchMobile.filter === "belegt" ? "An diesem Gerät ist nichts gesteckt." : "Dieses Gerät hat keine Anschlüsse."}</p>` : ""}
    ${rows.data.length ? list(rows.data) : ""}
    ${rows.power.length ? `<h3 class="patch-pick-head">Strom</h3>${list(rows.power)}` : ""}`;
}

// Zeichnet den Patch-Modus als Liste in `container`: `racks` = gezeigte Schränke, `headHtml` der Seitenkopf
// (app-racks.js), `ctx` der Rückruf-Satz des Patch-Modus (redraw, reload, setMode, focusPort, openDetails).
function renderPatchMobile(container, racks, ctx, headHtml) {
  const PM = window.dokuRackPatchMobile;
  const g = patchUi.graph;
  const rackKey = racks.map((r) => r.id).join(",");
  // Nur bei einem Schrank fällt sein Name aus den Meldungen heraus.
  const rackName = racks.length === 1 ? racks[0].name : "";
  if (patchMobile.rackKey !== rackKey) {
    patchMobile.rackKey = rackKey;
    patchMobile.deviceId = null;
    patchMobile.filter = "alle";
  }
  // Startpunkt gewählt oder Umstecken begonnen: zur Geräteliste, dort wird das Ziel gewählt.
  const key = PM.startKey(patchUi);
  if (key && key !== patchMobile.startKey) {
    patchMobile.deviceId = null;
    patchMobile.filter = "alle"; // das Ziel ist ein freier Anschluss — ein Filter „Belegt“ würde ihn verstecken
    patchMobile.defaultsOpen = false; // die Vorgaben sind gewählt, jetzt zählen die Geräte
  }
  patchMobile.startKey = key;
  const dev = patchMobile.deviceId !== null && g ? g.devices.get(patchMobile.deviceId) : null;
  if (!dev) patchMobile.deviceId = null;

  const last = patchUi.undo[patchUi.undo.length - 1];
  // Nur auf der Geräteliste, solange kein Schritt läuft, und nur, wenn es Dosen gibt.
  const plug = !dev && !patchUi.pending && !patchUi.moving && !!g && g.outletByPort.size > 0;
  container.innerHTML = `${headHtml}
    <section class="card patch-m no-print" aria-label="Patchen">
      <p class="patch-status patch-m-status" role="status" aria-live="polite">${patchMobileStatusHtml(!!dev, rackName)}</p>
      ${meState.canWrite && (last || plug) ? `<div class="cluster patch-m-tools">
        ${last ? `<button type="button" class="btn btn-secondary" data-patch-undo aria-label="Rückgängig: ${escapeHtml(last.label)}">Rückgängig</button>` : ""}
        ${plug ? `<button type="button" class="btn btn-secondary" data-pm-plug>Dose anschließen …</button>` : ""}
      </div>` : ""}
      ${dev ? "" : patchMobileDefaultsHtml()}
      ${rackNoticeBarsHtml(racks.map((r) => r.id))}
      ${dev ? patchMobilePortsHtml(dev) : patchMobileDevicesHtml(racks)}
      ${dev ? patchMobileDefaultsHtml() : ""}
    </section>`;

  // Rückgängig, Abbrechen, Fertig und die Vorgaben: dieselbe Verdrahtung wie am Rechner.
  patchWireBar(container, ctx);
  wireRackNoticeBars(container, ctx);
  container.querySelector("[data-pm-defaults]")?.addEventListener("toggle", (ev) => {
    patchMobile.defaultsOpen = ev.currentTarget.open;
  });
  const show = (deviceId) => {
    patchMobile.deviceId = deviceId;
    ctx.redraw();
    window.scrollTo(0, 0);
    container.querySelector("[data-pm-focus]")?.focus({ preventScroll: true });
  };
  container.querySelectorAll("[data-pm-device]").forEach((b) => b.addEventListener("click", () => show(Number(b.dataset.pmDevice))));
  container.querySelector("[data-pm-back]")?.addEventListener("click", () => show(null));
  container.querySelector("[data-pm-plug]")?.addEventListener("click", () => openOutletPlugDialog(ctx));
  container.querySelector("[data-pm-marks]")?.addEventListener("click", (ev) => openPortMarksDialog(Number(ev.currentTarget.dataset.pmMarks), ctx));
  container.querySelector("[data-pm-outlets]")?.addEventListener("click", (ev) => openPatchOutletDialog(Number(ev.currentTarget.dataset.pmOutlets), ctx));
  container.querySelectorAll("[data-pm-filter]").forEach((b) =>
    b.addEventListener("click", () => {
      patchMobile.filter = b.dataset.pmFilter;
      ctx.redraw();
      container.querySelector(`[data-pm-filter="${patchMobile.filter}"]`)?.focus({ preventScroll: true });
    })
  );
  // „Details und Beschriftung“ kennt nur die Anschlüsse der gezeigten Schränke (app-racks.js onPortClick).
  const foreign = !!dev && !racks.some((r) => r.id === dev.rack_id);
  const portCtx = foreign ? { ...ctx, openDetails: null } : ctx;
  container.querySelectorAll("[data-pm-port]").forEach((b) => b.addEventListener("click", () => patchClick(Number(b.dataset.pmPort), portCtx)));
}

// Bildschirm gedreht oder Fenster über die Grenze gezogen: die offene Patch-Ansicht wechselt zwischen Liste und
// Zeichnung. Lesende haben den Patch-Modus nur als Liste — über der Grenze endet er für sie.
if (window.matchMedia) {
  window.matchMedia(PATCH_MOBILE_QUERY).addEventListener("change", (ev) => {
    // Nur solange eine Schrankansicht im Patch-Modus offen ist (patchUi bleibt nach dem Verlassen stehen).
    const open = document.querySelector(ev.matches ? "#view .patch-strip" : "#view .patch-m");
    if (!open || !patchUi.on || !patchUi.ctx || document.querySelector(".overlay .dialog-card, dialog[open]")) return;
    if (!ev.matches && !meState.canWrite) patchUi.ctx.setMode(false);
    else patchUi.ctx.render();
  });
}
