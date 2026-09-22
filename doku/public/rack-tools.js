// --- Schrank-Werkzeuge (Runde 3, Spec §5) -------------------------------------------------------
//
// Alles, was die Schrankansicht in Runde 3 dazubekommen hat, ohne dass app.js noch weiter wächst:
// das Port-Popover mit Beschriftung, die Kaskade „Gegenstelle in anderem Schrank" (Schrank → Gerät
// → freier Port), die Patchliste als Druckblatt, der Kompakt-Umschalter und die CSV/Druck-Ausgabe
// der Kabelliste. app.js ruft von hier genau die Funktionen auf, die an seinen Nahtstellen stehen.
//
// Benutzt aus app.js: `api`, `escapeHtml`, `meState`. Geladen wird die Datei nach app.js;
// aufgerufen wird hier beim Laden nichts.

// Höhe einer Höheneinheit in Pixeln. Dieselben zwei Zahlen stehen in styles.css an
// `.rack-body`/`.rack-body.compact` — sie müssen übereinstimmen, weil die Gerätekästen und die
// HE-Skala ihre Position in Pixeln gesetzt bekommen, der Lochreihen-Verlauf des Schranks aber aus
// dem CSS kommt.
const RACK_U_PX = 76;
const RACK_U_PX_COMPACT = 44;
const RACK_COMPACT_KEY = "doku.rack.compact";

// Reine Betrachter-Bequemlichkeit (Spec §5.4), deshalb localStorage und nicht das Theme-Cookie:
// „zeig mir den Schrank gedrängter" ist eine Vorliebe dieses einen Browsers an diesem einen
// Arbeitsplatz, kein Zustand, den irgendeine andere App der Domain lesen müsste.
function rackCompactEnabled() {
  try {
    return localStorage.getItem(RACK_COMPACT_KEY) === "1";
  } catch {
    return false;
  }
}

function setRackCompact(on) {
  try {
    localStorage.setItem(RACK_COMPACT_KEY, on ? "1" : "0");
  } catch {
    /* Privater Modus o.ä. — dann gilt die Einstellung eben nur für diesen Seitenaufruf. */
  }
}

function rackUnitPx() {
  return rackCompactEnabled() ? RACK_U_PX_COMPACT : RACK_U_PX;
}

// „belegt 6 / 12 HE" + schmaler Balken (Spec §5.4). Die Zahl steht IMMER daneben — der Balken
// allein wäre Status nur über Länge und Farbe.
function rackUsageHtml(usedU, heightU) {
  const total = Number(heightU) || 0;
  const used = Math.max(0, Math.min(Number(usedU) || 0, total));
  const percent = total > 0 ? Math.round((used / total) * 100) : 0;
  return `<div class="rack-usage">
    <span class="rack-usage-text">belegt ${used} / ${total} HE</span>
    <span class="rack-usage-bar" aria-hidden="true"><span style="width:${percent}%"></span></span>
  </div>`;
}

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
    rackPeerIndex.set(c.port_a_id, {
      id: c.port_b_id,
      rack: c.rack_b_name,
      device: c.device_b_name,
      port: c.port_b_number,
      label: c.port_b_label || "",
    });
    rackPeerIndex.set(c.port_b_id, {
      id: c.port_a_id,
      rack: c.rack_a_name,
      device: c.device_a_name,
      port: c.port_a_number,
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
  return `${peer.rack} / ${peer.device}, Port ${peer.port}${peer.label ? ` (${peer.label})` : ""}`;
}

// --- Kleines Popover am Element -----------------------------------------------------------------
//
// Ein Port ist 22 px groß und sitzt in einer Reihe von 48 Geschwistern — ein modaler Dialog für
// „Beschriftung eintragen" wäre dafür zu schwer. Das Popover hängt an <body> (nicht im Schrank,
// dessen overflow:hidden es abschneiden würde) und liegt per position:fixed über dem Auslöser.
let openRackPopoverEl = null;
let openRackPopoverAnchor = null;
let rackPopoverDismiss = null;

function closeRackPopover() {
  if (!openRackPopoverEl) return;
  openRackPopoverEl.remove();
  openRackPopoverEl = null;
  openRackPopoverAnchor = null;
  if (rackPopoverDismiss) {
    document.removeEventListener("mousedown", rackPopoverDismiss, true);
    document.removeEventListener("keydown", rackPopoverDismiss, true);
    window.removeEventListener("resize", closeRackPopover);
    rackPopoverDismiss = null;
  }
}

// Gibt das Popover zurück — oder `null`, wenn derselbe Auslöser gerade schon eines offen hatte:
// ein zweiter Klick auf dasselbe ⋯ (oder denselben Port) schließt es wieder, statt es zu- und
// sofort wieder aufzuklappen. Dafür lässt der Zuhörer unten einen Klick AUF den Auslöser
// ausdrücklich stehen; das Zumachen übernimmt dann dieser Zweig hier.
function openRackPopover(anchorEl, html, extraClass) {
  if (openRackPopoverEl && openRackPopoverAnchor === anchorEl) {
    closeRackPopover();
    return null;
  }
  closeRackPopover();
  const el = document.createElement("div");
  el.className = `port-popover${extraClass ? " " + extraClass : ""}`;
  el.setAttribute("role", "dialog");
  el.innerHTML = html;
  document.body.appendChild(el);
  openRackPopoverEl = el;
  openRackPopoverAnchor = anchorEl;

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

  const first = el.querySelector("input, button, a");
  if (first) first.focus();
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

// --- Port-Popover -------------------------------------------------------------------------------
//
// Klick auf einen freien Port öffnete bis Runde 3 sofort den Verbindungsmodus. Jetzt fragt er
// erst, was gemeint war (Spec §5.2): beschriften, im selben Schrank verbinden oder die Gegenstelle
// in einem anderen Schrank suchen.
// opts: {port, device, canWrite, onConnect, onCrossRack, onSaved}
function openRackPortPopover(anchorEl, opts) {
  const { port, device } = opts;
  const kindLabel = port.kind === "sfp" ? "SFP-Port" : "Port";
  const canWrite = opts.canWrite !== false;
  const html = `
    <div class="row"><strong>${escapeHtml(device.name)}</strong> · ${kindLabel} ${port.port_number}</div>
    <div class="row muted">Zustand: frei</div>
    ${
      canWrite
        ? `<label for="pp-label">Beschriftung</label>
           <input id="pp-label" type="text" maxlength="120" value="${escapeHtml(port.label || "")}" placeholder="z.B. Dose 1.12">
           <div id="pp-error" class="field-error"></div>
           <div class="actions">
             <button type="button" class="btn btn-ghost btn-sm" id="pp-save">Beschriftung speichern</button>
             <button type="button" class="btn btn-primary btn-sm" id="pp-connect">Verbindung anlegen</button>
           </div>
           <div class="actions">
             <button type="button" class="btn btn-ghost btn-sm" id="pp-cross">Gegenstelle in anderem Schrank…</button>
           </div>`
        : `<div class="row muted">Beschriftung: ${port.label ? escapeHtml(port.label) : "—"}</div>`
    }
  `;
  const el = openRackPopover(anchorEl, html);
  if (!el || !canWrite) return el;

  el.querySelector("#pp-connect").addEventListener("click", () => {
    closeRackPopover();
    opts.onConnect();
  });
  el.querySelector("#pp-cross").addEventListener("click", () => {
    closeRackPopover();
    opts.onCrossRack();
  });
  el.querySelector("#pp-save").addEventListener("click", async () => {
    const value = el.querySelector("#pp-label").value;
    try {
      await api(`/api/ports/${port.id}`, { method: "PATCH", body: JSON.stringify({ label: value }) });
      closeRackPopover();
      opts.onSaved();
    } catch (err) {
      el.querySelector("#pp-error").textContent = err.message;
    }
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
// verschiedene Zeichen: `.status-ok` mit „✓" aus dem Markup (so hält es tokens.css überall),
// `.field-error` mit dem „! ", das die Marke selbst davorsetzt. Bis Runde 3 hing hier
// durchgehend `.field-error` — ein geglücktes Speichern stand damit rot und mit Ausrufezeichen
// da („! Gespeichert.").
function setRackFieldStatus(el, text, ok) {
  if (!el) return;
  el.className = `rack-field-status ${ok ? "status-ok" : "field-error"}`;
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
    alert(err.message);
    return;
  }
  // Nur Schränke, in denen überhaupt ein freier Port steckt.
  const usable = racks
    .map((r) => ({
      rack: r.rack,
      devices: r.devices
        .map((d) => ({ ...d, ports: d.ports.filter((p) => !p.connected && p.id !== excludePortId) }))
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
      .map((d, i) => `<option value="${i}">${escapeHtml(d.name)} · HE ${d.position_u}</option>`).join("");
    fillPorts();
  }
  function fillPorts() {
    const r = usable[Number(rackSel.value)];
    const d = r.devices[Number(deviceSel.value)];
    portSel.innerHTML = d.ports
      .map(
        (p) =>
          `<option value="${p.id}">${p.kind === "sfp" ? "SFP " : "Port "}${p.nr}${
            p.label ? " · " + escapeHtml(p.label) : ""
          }</option>`
      )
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
    opts.onPick(portId, `${r.rack.name} / ${d.name}, Port ${port ? port.nr : ""}`);
  });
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
    alert(err.message);
    return;
  }
  let area = document.getElementById("patchlist-print");
  if (!area) {
    area = document.createElement("div");
    area.id = "patchlist-print";
    document.body.appendChild(area);
  }
  const today = new Date().toLocaleDateString("de-DE");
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
          <th>Port</th><th>Art</th><th>Beschriftung</th><th>Gegenstelle</th><th>VLAN</th><th>Geschw.</th><th>Kabel</th>
        </tr></thead>
        <tbody>
          ${data.ports
            .map(
              (p) => `<tr>
            <td>${p.nr}</td>
            <td>${p.kind === "sfp" ? "SFP" : "RJ45"}</td>
            <td>${escapeHtml(p.label || "")}</td>
            <td>${
              p.peer
                ? escapeHtml(`${p.peer.rack} / ${p.peer.device}, Port ${p.peer.port}${p.peer.label ? " (" + p.peer.label + ")" : ""}`)
                : "frei"
            }</td>
            <td>${p.vlan === null || p.vlan === undefined ? "" : escapeHtml(String(p.vlan))}</td>
            <td>${escapeHtml(p.speed || "")}</td>
            <td>${escapeHtml(p.cable_type || "")}</td>
          </tr>`
            )
            .join("")}
        </tbody>
      </table>`
      }
    </div>
  `;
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
        c.rack_a_name, c.device_a_name, c.port_a_number, c.port_a_label || "",
        c.rack_b_name, c.device_b_name, c.port_b_number, c.port_b_label || "",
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
