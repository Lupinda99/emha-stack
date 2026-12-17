// hardware-ui.js — Inventar-Tiefe auf der Geräteseite (Agent 2.9, Paket rp-agent29, Migration 080).
//
// Vier Stellen, je eine Adresse (keine Angabe doppelt):
//   Details › Hardware und BIOS        Prozessor, Speicherriegel, BIOS/Firmware, TPM, Secure Boot, Entra ID,
//                                      Akku, Monitore, USB, Hardwarealter (geschätzt, nur ohne Anschaffungsdatum)
//   Details › Laufwerke                physische Datenträger mit Typ (SSD/HDD/NVMe), Bus, Firmware
//   Details › Netzwerkadapter          physische Adapter mit Adressen, DHCP, Geschwindigkeit, Treiber
//   Details › Betriebssystem und Software   Edition, Installation, letzter Start, Gebietsschema, letzte Anmeldung,
//                                      Office, Browser, .NET, Java, PowerShell, Windows-Funktionen, Store-Apps
// Daten: GET /api/rmm/customers/:id/hardware/agents/:agentId (lib/hardware-routes.js, Recht rmm.view — wie das
// übrige Live-Inventar; ohne das Recht ruft device-page-ui.js gar nicht erst auf). Ein Agent vor 2.9 hat keinen
// Block: dann steht „nicht gemeldet (ab Agent 2.9)“ statt einer leeren Karte.
//
// Zustände immer mit Zeichen UND Wort (✓ ! ✕ –), Klassen aus tokens.css (.status-*, .kv-list, .data-table,
// .card). Oben der reine Teil (ohne DOM, getestet in doku/hardware-ui.test.js), unten das Laden im Browser.
// Klassisches Skript vor device-page-ui.js.
"use strict";

(function (root) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const DATE = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" });
  const DATE_TIME = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const valid = (v) => v && Number.isFinite(Date.parse(v));
  const deDate = (v) => (valid(v) ? DATE.format(new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T12:00:00Z` : v)) : "");
  const deDateTime = (v) => (valid(v) ? DATE_TIME.format(new Date(v)) : "");
  const deNum = (n, digits = 1) => (Number.isFinite(Number(n)) ? Number(n).toLocaleString("de-DE", { maximumFractionDigits: digits }) : "");
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

  // Zustand → Zeichen, Wort, Klasse (tokens.css). kind: ok | warn | fail | unknown
  const SIGN = { ok: "✓", warn: "!", fail: "✕", unknown: "–" };
  const CLS = { ok: "st-text st-ok is-quiet", warn: "st-text st-warn", fail: "st-text st-crit", unknown: "st-text st-none" };
  function stateHtml(kind, word) {
    const k = SIGN[kind] ? kind : "unknown";
    return `<span class="${CLS[k]}"><span aria-hidden="true">${SIGN[k]}</span> ${esc(word)}</span>`;
  }

  const noteOf = (hw, part) => (isObj(hw) && isObj(hw.notes) && typeof hw.notes[part] === "string" ? hw.notes[part] : "");

  function tpmView(hw) {
    const t = isObj(hw) ? hw.tpm : null;
    const note = noteOf(hw, "tpm");
    if (!isObj(t) || typeof t.present !== "boolean") return { kind: "unknown", word: `nicht lesbar${note ? ` (${note})` : ""}` };
    // Kein TPM und Secure Boot aus sind Hinweise („!“, prüfen), keine Störung — wie im Compliance-Bericht (rmm-report.js
    // „warn“) und in den Checks (Hinweis b, Nachzug rp). Ein Verstoß wird es erst über eine Grundschutz-Vorgabe.
    if (!t.present) return { kind: "warn", word: "kein TPM" };
    const v = t.version ? ` ${t.version}` : "";
    if (t.ready === true) return { kind: "ok", word: `TPM${v} bereit` };
    if (t.ready === false) return { kind: "warn", word: `TPM${v} vorhanden, nicht bereit` };
    return { kind: "unknown", word: `TPM${v} vorhanden, Bereitschaft nicht lesbar${note ? ` (${note})` : ""}` };
  }

  function secureBootView(hw) {
    const s = isObj(hw) ? hw.secureBoot : null;
    if (s === true) return { kind: "ok", word: "an" };
    if (s === false) return { kind: "warn", word: "aus" };
    if (isObj(hw) && isObj(hw.bios) && hw.bios.firmwareType === "BIOS") return { kind: "unknown", word: "nicht möglich (BIOS-Start)" };
    const note = noteOf(hw, "secureBoot");
    return { kind: "unknown", word: `nicht ermittelbar${note ? ` (${note})` : ""}` };
  }

  const ENTRA = {
    azureAd: { kind: "ok", word: "Entra ID (Cloud)" },
    hybrid: { kind: "ok", word: "Entra ID hybrid (mit Domäne)" },
    workplace: { kind: "unknown", word: "nur registriert (Arbeitsplatz)" },
    none: { kind: "unknown", word: "kein Beitritt" },
  };
  function entraView(hw) {
    const e = isObj(hw) ? hw.entra : null;
    if (!isObj(e) || !ENTRA[e.joined]) {
      const note = noteOf(hw, "entra");
      return { kind: "unknown", word: `nicht ermittelbar${note ? ` (${note})` : ""}`, tenant: "" };
    }
    return { ...ENTRA[e.joined], tenant: [e.tenantName, e.tenantId].filter(Boolean).join(" · ") };
  }

  // Akku: ab 80 % gut, ab 50 % schwach, darunter verbraucht.
  function batteryView(hw) {
    const b = isObj(hw) ? hw.battery : null;
    if (!isObj(b) || typeof b.present !== "boolean") return { kind: "unknown", word: "nicht lesbar" };
    if (!b.present) return { kind: "unknown", word: "kein Akku" };
    const h = b.healthPercent;
    if (!Number.isInteger(h)) return { kind: "unknown", word: `Gesundheit nicht lesbar${noteOf(hw, "battery") ? ` (${noteOf(hw, "battery")})` : ""}` };
    if (h >= 80) return { kind: "ok", word: `${h} % — gut` };
    if (h >= 50) return { kind: "warn", word: `${h} % — schwach` };
    return { kind: "fail", word: `${h} % — verbraucht` };
  }

  const kv = (label, value, { html = false, mono = false } = {}) => {
    const has = value !== null && value !== undefined && String(value).trim() !== "";
    return has ? `<dt>${esc(label)}</dt><dd${mono ? ' class="mono"' : ""}>${html ? value : esc(String(value))}</dd>` : "";
  };
  const card = (title, inner, meta = "") => `<section class="card"><div class="card-head"><h2>${esc(title)}</h2>${meta ? `<span class="card-meta">${meta}</span>` : ""}</div>${inner}</section>`;
  const stand = (r) => (r && r.collectedAt ? `Stand ${esc(deDateTime(r.collectedAt))}` : "");
  const muted = (text) => `<p class="m-0 text-sm muted">${esc(text)}</p>`;
  const missing = (hw, part, empty) => {
    const n = noteOf(hw, part);
    return muted(n ? `Nicht lesbar: ${n}.` : empty);
  };
  const table = (caption, cols, rows) => `<div class="table-wrap"><table class="data-table is-compact is-cards">
    <caption class="sr-only">${esc(caption)}</caption>
    <thead><tr>${cols.map((c) => `<th scope="col"${c.num ? ' class="num"' : ""}>${esc(c.label)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((cells) => `<tr>${cells.map((cell, i) => {
      const c = cols[i];
      const tag = i === 0 ? "th" : "td";
      return `<${tag}${i === 0 ? ' scope="row"' : ""} data-label="${esc(c.label)}"${c.num ? ' class="num"' : ""}>${cell}</${tag}>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>`;

  // Agent vor 2.9 (oder noch kein Inventar seit dem Update).
  function notReportedHtml(r, title = "Hardware-Inventar") {
    const v = r && r.agentVersion ? ` Dieser Agent: ${r.agentVersion}.` : "";
    return card(title, muted(`${(r && r.notReported) || "nicht gemeldet (ab Agent 2.9)"} — der Agent liefert diese Angaben ab Version ${(r && r.minAgent) || "2.9.0"} mit dem täglichen Inventar.${v}`));
  }

  // Details › Hardware und BIOS
  function hardwareHtml(r) {
    if (!r || !r.reported || !isObj(r.hardware)) return notReportedHtml(r);
    const hw = r.hardware;
    const cpu = isObj(hw.cpu) ? hw.cpu : null;
    const mem = isObj(hw.memory) ? hw.memory : null;
    const cpuHtml = cpu ? `<dl class="kv-list">
        ${kv("Modell", cpu.name)}
        ${kv("Kerne / Threads", cpu.cores || cpu.logicalProcessors ? `${cpu.cores ?? "–"} / ${cpu.logicalProcessors ?? "–"}` : "")}
        ${kv("Takt (max.)", cpu.maxClockMHz ? `${deNum(cpu.maxClockMHz / 1000, 2)} GHz` : "")}
        ${kv("Sockel", cpu.sockets && cpu.sockets > 1 ? String(cpu.sockets) : "")}
      </dl>` : missing(hw, "cpu", "Nicht gemeldet.");
    const slots = mem && Array.isArray(mem.slots) ? mem.slots : [];
    const memHtml = mem ? `<p class="mt-0 text-sm">${esc([mem.totalGb ? `${deNum(mem.totalGb)} GB gesamt` : "", mem.slotsTotal ? `${slots.length} von ${mem.slotsTotal} Steckplätzen belegt` : slots.length ? `${slots.length} Riegel` : ""].filter(Boolean).join(" · "))}</p>
      ${slots.length ? table("Speicherriegel", [{ label: "Steckplatz" }, { label: "Größe", num: true }, { label: "Takt", num: true }, { label: "Hersteller" }, { label: "Teilenummer" }],
        slots.map((s) => [esc(s.bankLabel || "–"), s.capacityGb ? `${esc(deNum(s.capacityGb))} GB` : "–", s.speedMHz ? `${esc(s.speedMHz)} MHz` : "–", esc(s.manufacturer || "–"), `<span class="mono">${esc(s.partNumber || "–")}</span>`])) : ""}`
      : missing(hw, "memory", "Nicht gemeldet.");
    const bios = isObj(hw.bios) ? hw.bios : null;
    const t = tpmView(hw);
    const sb = secureBootView(hw);
    const en = entraView(hw);
    const firmwareHtml = `<dl class="kv-list">
        ${bios ? kv("BIOS", [bios.vendor, bios.version].filter(Boolean).join(" ")) + kv("BIOS-Datum", deDate(bios.releaseDate)) + kv("SMBIOS", bios.smbiosVersion) + kv("Start", bios.firmwareType) : kv("BIOS", noteOf(hw, "bios") ? `nicht lesbar (${noteOf(hw, "bios")})` : "nicht gemeldet")}
        ${kv("TPM", stateHtml(t.kind, t.word) + (hw.tpm && hw.tpm.manufacturer ? ` <span class="text-xs muted">(${esc(hw.tpm.manufacturer)})</span>` : ""), { html: true })}
        ${kv("Secure Boot", stateHtml(sb.kind, sb.word), { html: true })}
        ${kv("Entra ID", stateHtml(en.kind, en.word) + (en.tenant ? `<div class="text-xs muted">${esc(en.tenant)}</div>` : ""), { html: true })}
        ${r.age ? kv("Alter", `${esc(r.age.text)}${r.age.source === "bios" ? ` <span class="text-xs muted">BIOS vom ${esc(deDate(r.age.date))}</span>` : ""}`, { html: true }) : ""}
      </dl>
      ${r.age ? `<p class="mt-2 mb-0 text-xs muted">Geschätzt, weil am Gerät kein Anschaffungsdatum gepflegt ist (Einstellungen › Allgemein). Berichte und „älter als 5 Jahre“ zählen nur das Anschaffungsdatum.</p>` : ""}`;
    const bat = batteryView(hw);
    const b = isObj(hw.battery) ? hw.battery : null;
    const batteryHtml = b && b.present ? card("Akku", `<dl class="kv-list">
        ${kv("Gesundheit", stateHtml(bat.kind, bat.word), { html: true })}
        ${kv("Kapazität", b.designCapacity && b.fullChargeCapacity ? `${deNum(b.fullChargeCapacity / 1000)} von ${deNum(b.designCapacity / 1000)} Wh` : "")}
        ${kv("Ladezyklen", b.cycleCount)}
      </dl>`) : "";
    const monitors = Array.isArray(hw.monitors) ? hw.monitors : null;
    const monitorHtml = card("Monitore", monitors === null ? missing(hw, "monitors", "Nicht gemeldet.")
      : monitors.length ? table("Monitore", [{ label: "Monitor" }, { label: "Größe", num: true }, { label: "Baujahr", num: true }, { label: "Seriennummer" }],
        monitors.map((m) => [esc([m.manufacturer, m.model].filter(Boolean).join(" ") || "–"), m.sizeInches ? `${esc(deNum(m.sizeInches))}″` : "–", esc(m.yearOfManufacture || "–"), `<span class="mono">${esc(m.serial || "–")}</span>`]))
        : muted("Kein Monitor angeschlossen (oder keiner meldet sich)."));
    const usb = Array.isArray(hw.usb) ? hw.usb : null;
    const USB_CLASS = { storage: "Massenspeicher", printer: "Drucker", audio: "Audio", hid: "Eingabe", hub: "Hub", other: "Sonstiges" };
    const usbHtml = card("USB-Geräte", usb === null ? missing(hw, "usb", "Nicht gemeldet.")
      : usb.length ? table("USB-Geräte", [{ label: "Gerät" }, { label: "Art" }, { label: "Kennung" }],
        usb.map((u) => [esc(u.name || "–"), esc(USB_CLASS[u.class] || "Sonstiges"), `<span class="mono">${esc(u.vendorId)}:${esc(u.productId)}</span>`]))
        : muted("Keine USB-Geräte angeschlossen."));
    return `${card("Prozessor", cpuHtml, stand(r))}
      ${card("Arbeitsspeicher", memHtml)}
      ${card("Firmware und Sicherheit", firmwareHtml)}
      ${batteryHtml}
      ${monitorHtml}
      ${usbHtml}`;
  }

  // Details › Laufwerke: physische Datenträger
  function disksHtml(r) {
    if (!r || !r.reported || !isObj(r.hardware)) return notReportedHtml(r, "Physische Datenträger");
    const disks = Array.isArray(r.hardware.disks) ? r.hardware.disks : null;
    return card("Physische Datenträger", disks === null ? missing(r.hardware, "disks", "Nicht gemeldet.")
      : disks.length ? table("Physische Datenträger", [{ label: "Modell" }, { label: "Typ" }, { label: "Anschluss" }, { label: "Größe", num: true }, { label: "Firmware" }, { label: "Seriennummer" }],
        disks.map((d) => [esc(d.model || "–"), esc(d.mediaType || "unbekannt"), esc(d.busType || "–"), d.sizeGb ? `${esc(deNum(d.sizeGb, 0))} GB` : "–", `<span class="mono">${esc(d.firmware || "–")}</span>`, `<span class="mono">${esc(d.serial || "–")}</span>`]))
        : muted("Keine physischen Datenträger gemeldet."), stand(r));
  }

  // Details › Netzwerkadapter: physische Adapter
  function nicsHtml(r) {
    if (!r || !r.reported || !isObj(r.hardware)) return notReportedHtml(r, "Adapter laut Agent");
    const nics = Array.isArray(r.hardware.nics) ? r.hardware.nics : null;
    const speed = (mbps) => (!mbps ? "" : mbps >= 1000 ? `${deNum(mbps / 1000)} Gbit/s` : `${mbps} Mbit/s`);
    return card("Adapter laut Agent", nics === null ? missing(r.hardware, "nics", "Nicht gemeldet.")
      : nics.length ? table("Netzwerkadapter", [{ label: "Adapter" }, { label: "Status" }, { label: "MAC-Adresse" }, { label: "IP-Adressen" }, { label: "DHCP" }, { label: "Treiber" }],
        nics.map((n) => [
          `${esc(n.name || "–")}${n.description ? `<div class="text-xs fw-normal muted">${esc(n.description)}</div>` : ""}`,
          n.up ? stateHtml("ok", `verbunden${n.speedMbps ? `, ${speed(n.speedMbps)}` : ""}`) : stateHtml("unknown", "getrennt"),
          `<span class="mono">${esc(n.mac || "–")}</span>`,
          `<span class="mono">${esc([...(n.ipv4 || []), ...(n.ipv6 || [])].join(", ") || "–")}</span>`,
          n.dhcp === true ? "ja" : n.dhcp === false ? "nein (fest)" : "–",
          `<span class="mono">${esc(n.driverVersion || "–")}</span>`,
        ]))
        : muted("Keine physischen Adapter gemeldet."), stand(r));
  }

  const listOrMissing = (hw, values, part, empty) => (Array.isArray(values) ? (values.length ? esc(values.join(", ")) : esc(empty)) : esc(noteOf(hw, part) ? `nicht lesbar (${noteOf(hw, part)})` : "nicht gemeldet"));

  // Details › Betriebssystem und Software
  function systemHtml(r) {
    if (!r || !r.reported || !isObj(r.hardware)) return notReportedHtml(r, "Betriebssystem und Software");
    const hw = r.hardware;
    const os = isObj(hw.os) ? hw.os : null;
    const logon = isObj(hw.lastLogon) ? hw.lastLogon : null;
    const osHtml = os ? `<dl class="kv-list">
        ${kv("Edition", [os.edition, os.displayVersion].filter(Boolean).join(" "))}
        ${kv("Build", os.build, { mono: true })}
        ${kv("Installiert", deDateTime(os.installDate))}
        ${kv("Letzter Start", deDateTime(os.lastBootTime))}
        ${kv("Gebietsschema", os.locale)}
        ${kv("Zeitzone", os.timeZone)}
        ${kv("Letzte Anmeldung", logon ? `${logon.user} — ${deDateTime(logon.at)}` : noteOf(hw, "lastLogon") ? `nicht lesbar (${noteOf(hw, "lastLogon")})` : "")}
      </dl>` : missing(hw, "os", "Nicht gemeldet.");
    const browsers = os && Array.isArray(os.browsers) ? os.browsers : null;
    const runtimeHtml = os ? `<dl class="kv-list">
        ${kv("Office", os.officeVersion ? [os.officeVersion, os.officeProduct].filter(Boolean).join(" · ") : noteOf(hw, "office") ? `nicht lesbar (${noteOf(hw, "office")})` : "kein Microsoft 365 / Click-to-Run")}
        ${kv("Browser", browsers === null ? listOrMissing(hw, null, "browsers", "") : browsers.length ? esc(browsers.map((b) => `${b.name} ${b.version}`.trim()).join(", ")) : "keiner maschinenweit installiert", { html: true })}
        ${kv(".NET", listOrMissing(hw, os.netVersions, "netVersions", "keines gefunden"), { html: true })}
        ${kv("Java", listOrMissing(hw, os.javaVersions, "java", "keines installiert"), { html: true })}
        ${kv("PowerShell", [os.powershellVersion ? `Windows PowerShell ${os.powershellVersion}` : "", os.powershellCoreVersion ? `PowerShell ${os.powershellCoreVersion}` : ""].filter(Boolean).join(", ") || (noteOf(hw, "powershell") ? `nicht lesbar (${noteOf(hw, "powershell")})` : ""))}
      </dl>` : "";
    const features = os && Array.isArray(os.windowsFeatures) ? os.windowsFeatures : null;
    const featureHtml = card("Windows-Funktionen", features === null ? missing(hw, "windowsFeatures", "Nicht gemeldet.")
      : features.length ? `<details class="fold"><summary>${esc(features.length)} eingeschaltete ${features.length === 1 ? "Funktion" : "Funktionen"}</summary>
          <ul class="run-list">${features.map((f) => `<li class="mono">${esc(f)}</li>`).join("")}</ul></details>`
        : muted("Keine optionalen Funktionen eingeschaltet."));
    const apps = os && Array.isArray(os.storeApps) ? os.storeApps : null;
    const appHtml = card("Store-Apps", apps === null ? missing(hw, "storeApps", "Nicht gemeldet.")
      : apps.length ? `${noteOf(hw, "storeApps") ? `<p class="mt-0 text-xs muted">${esc(noteOf(hw, "storeApps"))}</p>` : ""}
          <details class="fold"><summary>${esc(apps.length)} ${apps.length === 1 ? "App" : "Apps"} (ohne Frameworks und Systembestandteile)</summary>
          ${table("Store-Apps", [{ label: "App" }, { label: "Version" }, { label: "Herausgeber" }], apps.map((a) => [esc(a.name), `<span class="mono">${esc(a.version || "–")}</span>`, esc(a.publisher || "–")]))}</details>`
        : muted("Keine Store-Apps außer Systembestandteilen."));
    return `${card("Betriebssystem", osHtml, stand(r))}
      ${os ? card("Office, Browser und Laufzeiten", runtimeHtml) : ""}
      ${featureHtml}
      ${appHtml}`;
  }

  const api = { stateHtml, tpmView, secureBootView, entraView, batteryView, notReportedHtml, hardwareHtml, disksHtml, nicsHtml, systemHtml };

  // --- Browser -----------------------------------------------------------------------------------
  // Ein Abruf je Agent für 30 s: wer zwischen den Unterpunkten wechselt, lädt nicht viermal.
  const cache = new Map();
  async function load(customerId, agentId) {
    const key = `${customerId}:${agentId}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 30000) return hit.promise;
    const promise = root.api(`/api/rmm/customers/${encodeURIComponent(customerId)}/hardware/agents/${encodeURIComponent(agentId)}`);
    cache.set(key, { at: Date.now(), promise });
    promise.catch(() => cache.delete(key));
    return promise;
  }
  const RENDER = { hardware: hardwareHtml, disks: disksHtml, nics: nicsHtml, system: systemHtml };
  async function mount(el, { customerId, agentId, part }) {
    if (!el) return;
    el.innerHTML = `<section class="card">${root.loadingTextHtml ? root.loadingTextHtml("Lädt Hardware-Inventar …") : ""}</section>`;
    try {
      const r = await load(customerId, agentId);
      if (el.isConnected) el.innerHTML = (RENDER[part] || hardwareHtml)(r);
    } catch (err) {
      if (el.isConnected) el.innerHTML = card("Hardware-Inventar", `<p class="m-0 text-sm">${stateHtml("fail", `nicht geladen: ${friendlyFetchError(err)}`)}</p>`);
    }
  }

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuHardware = { ...api, load, mount };
})(typeof window !== "undefined" ? window : globalThis);
