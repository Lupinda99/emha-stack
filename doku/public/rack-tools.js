// --- Schrank-Werkzeuge (Runde 3, Spec §5) -------------------------------------------------------
//
// Alles, was die Schrankansicht in Runde 3 dazubekommen hat, ohne dass app.js noch weiter wächst:
// die Kaskade „Gegenstelle in anderem Schrank" (Schrank → Gerät → freier Port), die Patchliste als
// Druckblatt und die CSV/Druck-Ausgabe der Kabelliste. app.js ruft von hier genau die Funktionen auf,
// die an seinen Nahtstellen stehen. (Der Kompakt-Umschalter ist seit 2026-12-23 weg: „Einpassen“ und
// − / + der Schrankansicht machen den Schrank so klein, wie man ihn will.)
// Das frühere Port-Popover („was ist gemeint: beschriften, verbinden, Gegenstelle anderswo") ist
// seit 2026-09-23 weg (Nutzerwunsch: keine Beschriftungsabfrage mehr beim ersten Klick) — Klick auf
// einen freien Port merkt ihn in app.js direkt als Startpunkt vor, die Beschriftung steht jetzt im
// Abschlussdialog. Der kleine Popover-Baukasten (openRackPopover/closeRackPopover) trägt das Geräte-Überfallmenü
// (openRackMenu) und im Patch-Modus das Fenster an einem belegten Anschluss (racks-patch-ui.js).
//
// Benutzt aus app.js: `api`, `escapeHtml`, `meState`. Geladen wird die Datei nach app.js;
// aufgerufen wird hier beim Laden nichts.

// Was in der Gerätezeile nicht hinpasst, steht im `title` des IP-Felds: MAC, Betriebssystem und
// Standort aus dem Inventar (Spec §5.5). Die IP selbst bleibt sichtbar — sie ist das, wonach man
// im Schrank sucht.
function inventoryTitle(inv) {
  const parts = [inv.name];
  if (inv.ip_adresse) parts.push(`IP ${inv.ip_adresse}`);
  if (inv.mac_adresse) parts.push(`MAC ${inv.mac_adresse}`);
  if (inv.os) parts.push(inv.os);
  if (inv.location_name) parts.push(inv.location_name);
  return parts.filter(Boolean).join(" · ");
}

// --- Gegenstellen über Schrankgrenzen hinweg ----------------------------------------------------
//
// `GET /api/racks/:id` liefert die Verbindungen dieses Schranks, aber nur mit Port-Kennungen —
// hängt das andere Ende in einem anderen Schrank, kennt die Schrankansicht dessen Namen nicht und
// schrieb bis Runde 3 „anderer Schrank" (Spec §5.3). Die Kundenliste der Verbindungen bringt zu
// jedem Port den Schrank-, Geräte- und Portnamen mit; renderRackEditor füllt damit diesen Index,
// und jede Stelle, die eine Gegenstelle benennen will, fragt hier nach.
let rackPeerIndex = new Map();

function buildRackPeerIndex(connections) {
  rackPeerIndex = new Map();
  for (const c of connections || []) {
    // Kabel zu einem Gerät, das in keinem Schrank hängt: kein Anschluss am anderen Ende, sondern Name und Raum.
    if (window.dokuRackPatch.isOutside(c)) {
      rackPeerIndex.set(c.port_a_id, { id: null, outside: true, rack: "", device: c.end_name, room: c.end_room, label: "" });
      continue;
    }
    rackPeerIndex.set(c.port_a_id, {
      id: c.port_b_id,
      rack: c.rack_b_name,
      device: c.device_b_name,
      port: c.port_b_number,
      portText: window.dokuRackModel.peerPortText(c.port_b_kind, c.port_b_number, c.port_b_ordinal, c.device_b_model),
      label: c.port_b_label || "",
    });
    rackPeerIndex.set(c.port_b_id, {
      id: c.port_a_id,
      rack: c.rack_a_name,
      device: c.device_a_name,
      port: c.port_a_number,
      portText: window.dokuRackModel.peerPortText(c.port_a_kind, c.port_a_number, c.port_a_ordinal, c.device_a_model),
      label: c.port_a_label || "",
    });
  }
}

function rackPeerFor(portId) {
  return rackPeerIndex.get(portId) || null;
}

// „Serverschrank Archivraum / Switch EG, Port 12" — der Schrankname steht immer davor, auch wenn
// es derselbe ist: in der Kabelliste daneben steht er auch, und zwei Schreibweisen für dieselbe
// Sache sind schlimmer als ein Wort zu viel.
function rackPeerText(portId) {
  const peer = rackPeerFor(portId);
  if (!peer) return "";
  if (peer.outside) return window.dokuRackPatch.outsideText({ end_name: peer.device, end_room: peer.room });
  const text = peer.portText || `Port ${peer.port}`;
  return `${peer.rack} / ${peer.device}, ${text}${peer.label && peer.label !== text ? ` (${peer.label})` : ""}`;
}

// --- Kleines Popover am Element -----------------------------------------------------------------
//
// Ein Port ist 22 px groß und sitzt in einer Reihe von 48 Geschwistern — ein modaler Dialog für
// „Beschriftung eintragen" wäre dafür zu schwer. Das Popover hängt an <body> (nicht im Schrank,
// dessen overflow:hidden es abschneiden würde) und liegt per position:fixed über dem Auslöser.
let openRackPopoverEl = null;
let openRackPopoverAnchor = null;
let rackPopoverDismiss = null;
let rackPopoverOnClose = null;

function closeRackPopover() {
  if (!openRackPopoverEl) return;
  openRackPopoverEl.remove();
  openRackPopoverEl = null;
  openRackPopoverAnchor = null;
  const onClose = rackPopoverOnClose;
  rackPopoverOnClose = null;
  if (onClose) onClose();
  if (rackPopoverDismiss) {
    document.removeEventListener("mousedown", rackPopoverDismiss, true);
    document.removeEventListener("keydown", rackPopoverDismiss, true);
    window.removeEventListener("resize", closeRackPopover);
    window.removeEventListener("scroll", closeRackPopover);
    rackPopoverDismiss = null;
  }
}

// Gibt das Popover zurück — oder `null`, wenn derselbe Auslöser gerade schon eines offen hatte:
// ein zweiter Klick auf dasselbe ⋯ (oder denselben Port) schließt es wieder, statt es zu- und
// sofort wieder aufzuklappen. Dafür lässt der Zuhörer unten einen Klick AUF den Auslöser
// ausdrücklich stehen; das Zumachen übernimmt dann dieser Zweig hier.
// `onClose` läuft, sobald das Popover aus irgendeinem Grund zugeht.
function openRackPopover(anchorEl, html, extraClass, onClose) {
  if (openRackPopoverEl && openRackPopoverAnchor === anchorEl) {
    closeRackPopover();
    return null;
  }
  closeRackPopover();
  const el = document.createElement("div");
  el.className = `port-popover${extraClass ? " " + extraClass : ""}`;
  el.innerHTML = html;
  document.body.appendChild(el);
  openRackPopoverEl = el;
  openRackPopoverAnchor = anchorEl;
  rackPopoverOnClose = onClose || null;

  const rect = anchorEl.getBoundingClientRect();
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  let left = rect.left;
  if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;

  rackPopoverDismiss = (ev) => {
    if (ev.type === "keydown") {
      if (ev.key === "Escape") {
        ev.preventDefault(); // erledigt: Startpunkt und Auswahl der Ansicht dahinter bleiben
        closeRackPopover();
        anchorEl.focus();
      }
      return;
    }
    if (!el.contains(ev.target) && !anchorEl.contains(ev.target)) closeRackPopover();
  };
  document.addEventListener("mousedown", rackPopoverDismiss, true);
  document.addEventListener("keydown", rackPopoverDismiss, true);
  window.addEventListener("resize", closeRackPopover);
  // Es steht fest am Bildschirm: rollt die Seite, hinge es neben seinem Auslöser.
  window.addEventListener("scroll", closeRackPopover, { passive: true });

  const first = el.querySelector("input, button, a");
  if (first) first.focus({ preventScroll: true });
  return el;
}

// Überfallmenü eines Geräts im Schrank (⋯). Dieselben Klassen wie das Mehr-Menü der
// Kopfzeile, damit ein Überfallmenü überall gleich aussieht und sich gleich verhält.
// items: {label, onClick, danger?} oder {label, href}.
function openRackMenu(anchorEl, items) {
  const html = `<div class="rack-menu-items" role="menu">${items
    .map((it, i) =>
      it.href
        ? `<a class="menu-item" role="menuitem" href="${escapeHtml(it.href)}" data-rack-menu="${i}">${escapeHtml(it.label)}</a>`
        : `<button type="button" class="menu-item${it.danger ? " is-danger" : ""}" role="menuitem" data-rack-menu="${i}">${escapeHtml(
            it.label
          )}</button>`
    )
    .join("")}</div>`;
  const el = openRackPopover(anchorEl, html, "rack-menu");
  if (!el) return null;
  // Pfeiltasten wie im gemeinsamen Mehr-Menü (shared/more-menu.js); Esc schließt schon das Popover.
  el.addEventListener("keydown", (ev) => {
    const list = Array.from(el.querySelectorAll(".menu-item"));
    const i = list.indexOf(document.activeElement);
    let next = null;
    if (ev.key === "ArrowDown") next = list[(i + 1) % list.length];
    else if (ev.key === "ArrowUp") next = list[(i - 1 + list.length) % list.length];
    else if (ev.key === "Home") next = list[0];
    else if (ev.key === "End") next = list[list.length - 1];
    if (next) {
      ev.preventDefault();
      next.focus();
    }
  });
  el.querySelectorAll("[data-rack-menu]").forEach((node) => {
    node.addEventListener("click", () => {
      const item = items[Number(node.dataset.rackMenu)];
      closeRackPopover();
      if (item && item.onClick) item.onClick();
    });
  });
  return el;
}

// Beschriftungsfeld für den Dialog eines BELEGTEN Ports (Spec §5.2: „zusätzlich mit
// Beschriftungsfeld beider Ports"). Markup und Verdrahtung getrennt, weil der Dialog in app.js
// beide Seiten in einem Rutsch zusammensetzt.
function rackPortLabelFieldHtml(idPrefix, legend, label, canWrite) {
  if (!canWrite) {
    return `<div class="row muted">${escapeHtml(legend)}: ${label ? escapeHtml(label) : "keine Beschriftung"}</div>`;
  }
  return `<label for="${idPrefix}-input">${escapeHtml(legend)}</label>
    <div class="cluster">
      <input id="${idPrefix}-input" type="text" maxlength="120" value="${escapeHtml(label || "")}" placeholder="z.B. Dose 1.12">
      <button type="button" class="btn btn-ghost btn-sm" id="${idPrefix}-save">Speichern</button>
    </div>
    <div id="${idPrefix}-status" class="rack-field-status" role="status"></div>`;
}

// Rückmeldung unter dem Feld. Gelungen und schiefgegangen sehen verschieden aus UND tragen
// verschiedene Zeichen: `.st-text.st-ok` mit „✓" aus dem Markup (so hält es tokens.css überall),
// `.field-error` mit dem „! ", das die Marke selbst davorsetzt. Bis Runde 3 hing hier
// durchgehend `.field-error` — ein geglücktes Speichern stand damit rot und mit Ausrufezeichen
// da („! Gespeichert.").
function setRackFieldStatus(el, text, ok) {
  if (!el) return;
  el.className = `rack-field-status ${ok ? "st-text st-ok" : "field-error"}`;
  el.textContent = ok ? `✓ ${text}` : text;
}

function wireRackPortLabelField(idPrefix, portId, onSaved) {
  const btn = document.getElementById(`${idPrefix}-save`);
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const input = document.getElementById(`${idPrefix}-input`);
    const status = document.getElementById(`${idPrefix}-status`);
    try {
      await api(`/api/ports/${portId}`, { method: "PATCH", body: JSON.stringify({ label: input.value }) });
      setRackFieldStatus(status, "Gespeichert.", true);
      if (onSaved) onSaved();
    } catch (err) {
      setRackFieldStatus(status, err.message, false);
    }
  });
}

// --- Gegenstelle in einem anderen Schrank -------------------------------------------------------
//
// Kaskade Schrank → Gerät → freier Port aus `GET /api/customers/:id/racks-ports` (Spec §5.3).
// Belegte Ports stehen gar nicht erst in der Auswahl — ein Port, der schon ein Kabel hat, ist
// keine mögliche Gegenstelle, und eine Fehlermeldung nach dem Klick wäre der schlechtere Weg,
// das zu sagen.
async function openRackTargetPicker(customerId, opts) {
  const excludePortId = opts.excludePortId;
  let racks;
  try {
    racks = await api(`/api/customers/${customerId}/racks-ports`);
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  // Nur Schränke, in denen überhaupt ein freier Port steckt.
  const usable = racks
    .map((r) => ({
      rack: r.rack,
      devices: r.devices
        // Freie zuerst, dann die reservierten (mit ihrem Grund); an einen defekten lässt sich nichts stecken.
        .map((d) => ({ ...d, all: d.ports, ports: d.ports.filter((p) => !p.connected && p.id !== excludePortId && p.mark !== "defekt").sort((a, b) => !!a.mark - !!b.mark) }))
        .filter((d) => d.ports.length > 0),
    }))
    .filter((r) => r.devices.length > 0);

  if (usable.length === 0) {
    openDialog(`
      <h2>Gegenstelle auswählen</h2>
      <p class="muted">Bei diesem Kunden ist kein freier Port in einem anderen Gerät dokumentiert.</p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="tp-close">Schließen</button></div>
    `);
    document.getElementById("tp-close").addEventListener("click", closeDialog);
    return;
  }

  openDialog(`
    <h2>Gegenstelle auswählen</h2>
    <p class="muted">Schrank, Gerät und freier Port — auch in einem anderen Schrank desselben Kunden.</p>
    <label for="tp-rack">Schrank</label>
    <select id="tp-rack">
      ${usable
        .map(
          (r, i) =>
            `<option value="${i}">${escapeHtml(r.rack.name)}${
              r.rack.location_name ? " · " + escapeHtml(r.rack.location_name) : ""
            }</option>`
        )
        .join("")}
    </select>
    <label for="tp-device">Gerät</label>
    <select id="tp-device"></select>
    <label for="tp-port">Freier Port</label>
    <select id="tp-port"></select>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="tp-cancel">Abbrechen</button>
      <button type="button" class="btn btn-primary" id="tp-ok">Übernehmen</button>
    </div>
  `);

  const rackSel = document.getElementById("tp-rack");
  const deviceSel = document.getElementById("tp-device");
  const portSel = document.getElementById("tp-port");

  function fillDevices() {
    const r = usable[Number(rackSel.value)];
    deviceSel.innerHTML = r.devices
      .map((d, i) => `<option value="${i}">${escapeHtml(d.name)} · HE ${d.position_u}${d.shelf_id ? " (auf Fachboden)" : ""}</option>`).join("");
    fillPorts();
  }
  // Wie in der Schrankansicht: SFP und Strom je Art ab 1 gezählt („SFP 2", „Strom 1"), nicht mit der
  // durchlaufenden Portnummer der Datenbank („SFP 26").
  function portName(d, p) {
    const asPort = (x) => ({ id: x.id, kind: x.kind, port_number: x.nr });
    return window.dokuRackModel.portDisplay(asPort(p), { library_model: d.library_model, ports: d.all.map(asPort) });
  }
  function fillPorts() {
    const r = usable[Number(rackSel.value)];
    const d = r.devices[Number(deviceSel.value)];
    portSel.innerHTML = d.ports
      .map((p) => `<option value="${p.id}">${escapeHtml([portName(d, p), p.label, window.dokuRackPatch.markText(p)].filter(Boolean).join(" · "))}</option>`)
      .join("");
  }
  rackSel.addEventListener("change", fillDevices);
  deviceSel.addEventListener("change", fillPorts);
  fillDevices();

  document.getElementById("tp-cancel").addEventListener("click", () => {
    closeDialog();
    if (opts.onCancel) opts.onCancel();
  });
  document.getElementById("tp-ok").addEventListener("click", () => {
    const r = usable[Number(rackSel.value)];
    const d = r.devices[Number(deviceSel.value)];
    const portId = Number(portSel.value);
    const port = d.ports.find((p) => p.id === portId);
    closeDialog();
    opts.onPick(portId, `${r.rack.name} / ${d.name}, ${port ? portName(d, port) : "Port"}`);
  });
}

// Gegenstelle einer Patchlisten-Zeile: Schrank / Gerät, Anschluss (Name am Gerät), Beschriftung nur wenn sie etwas Eigenes sagt.
function patchPeerText(peer) {
  if (peer.outside) return window.dokuRackPatch.outsideText({ end_name: peer.device, end_room: peer.room });
  const text = window.dokuRackModel.peerPortText(peer.kind, peer.port, peer.ordinal, peer.model);
  return `${peer.rack} / ${peer.device}, ${text}${peer.label && peer.label !== text ? " (" + peer.label + ")" : ""}`;
}

// --- Patchliste als Druckblatt ------------------------------------------------------------------
//
// Dasselbe Verfahren wie printDeviceLabel in app.js: ein eigener Druckbereich im Dokument, der
// Bildschirm-Hauptbereich wird für den Druck ausgeblendet. Kopf: Kunde · Schrank · Gerät · Datum
// (Spec §5.2).
async function printRackPatchlist(deviceId) {
  let data;
  try {
    data = await api(`/api/devices/${deviceId}/patchlist`);
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  let area = document.getElementById("patchlist-print");
  if (!area) {
    area = document.createElement("div");
    area.id = "patchlist-print";
    document.body.appendChild(area);
  }
  const today = new Date().toLocaleDateString("de-DE");
  // Weg und Dose (Patchen 2026-12-21) aus dem schon geladenen Kundengraphen; Spalte nur, wenn es an einem Port mehr als
  // ein Kabel bis zum Ende gibt oder eine Dose aufliegt.
  const g = patchUi.graph && patchUi.customerId === data.customer.id ? patchUi.graph : null;
  const wayOf = (id) => (g && g.ports.has(id) ? window.dokuRackPatch.tracePath(g, id) : null);
  const wayText = (id) => {
    const w = wayOf(id);
    return w && (w.connIds.length > 1 || w.outletPortIds.length) ? window.dokuRackPatch.pathText(g, w) : "";
  };
  const withWays = !!g && data.ports.some((p) => wayText(p.id));
  area.innerHTML = `
    <div class="patchlist-sheet">
      <h1>Patchliste · ${escapeHtml(data.device.name)}</h1>
      <div class="pl-head">${escapeHtml(data.customer.name)} · ${escapeHtml(data.rack.name)} · ${escapeHtml(
    TYPE_LABELS[data.device.type] || data.device.type
  )} · Stand ${today}</div>
      ${
        data.ports.length === 0
          ? `<p>Dieses Gerät hat keine Ports.</p>`
          : `<table class="print-table">
        <thead><tr>
          <th>Port</th><th>Art</th><th>Beschriftung</th><th>Gegenstelle</th><th>Zweck</th><th>VLAN</th><th>Geschw.</th><th>Kabel</th>${withWays ? "<th>Weg, Dose</th>" : ""}
        </tr></thead>
        <tbody>
          ${data.ports
            .map(
              (p) => `<tr>
            <td>${p.nr >= window.dokuRackLibrary.EXTRA_BASE ? escapeHtml(window.dokuRackModel.portKindText(p.kind, p.nr, data.ports.filter((q) => q.kind === p.kind && q.nr <= p.nr).length)) : p.nr}</td>
            <td>${window.dokuRackModel.kindName(p.kind)}</td>
            <td>${escapeHtml(p.label || "")}</td>
            <td>${
              p.peer
                ? escapeHtml([patchPeerText(p.peer), window.dokuRackPatch.markText(p)].filter(Boolean).join(" · "))
                : escapeHtml(window.dokuRackPatch.markText(p) || "frei")
            }</td>
            <td>${p.purpose ? escapeHtml(window.dokuRackModel.PURPOSE_LABELS[p.purpose] || "") : ""}</td>
            <td>${p.vlan === null || p.vlan === undefined ? "" : escapeHtml(String(p.vlan))}</td>
            <td>${escapeHtml(p.speed || "")}</td>
            <td>${escapeHtml([p.cable_type, p.cable_color ? window.dokuRackPatch.colorLabel(p.cable_color) : "", window.dokuRackCables.lengthText(p.length_cm)].filter(Boolean).join(", "))}</td>
            ${withWays ? `<td>${escapeHtml(wayText(p.id))}</td>` : ""}
          </tr>`
            )
            .join("")}
        </tbody>
      </table>`
      }
    </div>
  `;
  // Ein vorher gedrucktes Schrankblatt soll nicht mit aufs Papier.
  document.getElementById("rack-sheet-print")?.replaceChildren();
  const viewEl = document.getElementById("view");
  viewEl.classList.add("no-print");
  window.print();
  const cleanup = () => {
    viewEl.classList.remove("no-print");
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
}

// --- Kabelliste: CSV und Druck ------------------------------------------------------------------
//
// Clientseitig aus den schon geladenen Zeilen (Spec §5.6) — kein zweiter Endpunkt für dieselben
// Daten. Semikolon und UTF-8 mit BOM, weil die Datei in Excel mit deutscher Ländereinstellung
// geöffnet wird: ohne BOM werden Umlaute zu Kästchen, mit Komma landet alles in einer Spalte.
function rackCsvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  // Eine Zelle, die mit =, +, - oder @ beginnt, wird von Excel als Formel gelesen. Ein
  // vorangestelltes Apostroph macht daraus wieder Text.
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  if (/[";\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

function connectionVlanText(c) {
  if (c.trunk) {
    return `Trunk, native ${c.vlan || "—"}${c.tagged_vlans ? `, getaggt ${c.tagged_vlans}` : ""}`;
  }
  return c.vlan === null || c.vlan === undefined ? "" : String(c.vlan);
}

// Port einer Kundenverbindung wie überall sonst benannt („SFP 1“, „LAN 2“, „Port 5“) statt der internen Nummer.
function connPortText(c, side) {
  return window.dokuRackModel.peerPortText(c[`port_${side}_kind`], c[`port_${side}_number`], c[`port_${side}_ordinal`], c[`device_${side}_model`]);
}

// Schrank, Gerät, Port und Beschriftung am anderen Ende; bei einem Gerät außerhalb der Schränke steht statt der Beschriftung sein Raum.
function connFarCells(c) {
  return window.dokuRackPatch.isOutside(c)
    ? ["außerhalb", c.end_name, "", c.end_room || ""]
    : [c.rack_b_name, c.device_b_name, connPortText(c, "b"), c.port_b_label || ""];
}

function connectionsCsvText(connections) {
  const header = [
    "Schrank A", "Gerät A", "Port A", "Beschriftung A",
    "Schrank B", "Gerät B", "Port B", "Beschriftung B",
    "VLAN", "Geschwindigkeit", "Kabeltyp", "Notiz",
  ];
  const lines = [header.map(rackCsvCell).join(";")];
  for (const c of connections) {
    lines.push(
      [
        c.rack_a_name, c.device_a_name, connPortText(c, "a"), c.port_a_label || "",
        ...connFarCells(c),
        connectionVlanText(c), c.speed || "", c.cable_type || "", c.note || "",
      ]
        .map(rackCsvCell)
        .join(";")
    );
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}

function rackFileSlug(text) {
  return String(text || "")
    .toLowerCase()
    .replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "kunde";
}

function downloadConnectionsCsv(customerName, connections) {
  const blob = new Blob([connectionsCsvText(connections)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `verbindungen-${rackFileSlug(customerName)}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
