// Kunden-Starter: Seite „Neuen Kunden einrichten“ (#/kunde-einrichten, #/kunde-einrichten/<entwurfId>).
// Plan docs/superpowers/plans/2026-11-20-kunden-starter.md, Task 8; Spec docs/superpowers/specs/2026-11-20-kunden-starter-design.md.
//
// Klassisches Skript im globalen Gültigkeitsbereich (index.html, nach app-customers.js): benutzt api(), can(),
// view, setHeaderPath, passwordInputHtml/wirePasswordInputs/secretBodyValue, stackDialog aus app.js bzw. shared/.
// Die Feldliste kommt aus starter-fields.js (window.STARTER_FIELDS), die Adressen aus nav-map.js (dokuNav).
//
// Aufbau: eine Seite, links Sprungmarken mit Stand je Abschnitt (shared .side-nav), rechts alle Abschnitte
// untereinander. Der Entwurf speichert selbst (1,5 s nach der letzten Änderung, beim Verlassen der Seite und
// beim Wechsel des Tabs). Passwörter stehen nie im payload, sondern im getrennten `secrets` (Pfad → Wert);
// Zeilen mit Passwort tragen vom Server eine `_key`, die unverändert zurückgeschickt wird. Die Maske „••••“
// heißt: gespeicherter Wert derselben Zeile bleibt, „“ löscht.
(function () {
  "use strict";

  const MASK = "••••";
  const AUTOSAVE_MS = 1500;
  const NAME_CHECK_MS = 500;
  const F = () => window.STARTER_FIELDS || [];
  const sec = (key) => F().find((s) => s.key === key);

  // Welche Felder eine Zeile zur „benutzten“ Zeile machen (wie lib/starter-validate.js USED; Auswahlfelder
  // mit Vorgabe zählen nicht, sonst wäre jede neue Zeile benutzt).
  const USED = {
    kontakte: ["name", "email", "telefon"],
    standorte: ["name", "strasse", "plz", "ort", "zugang", "arbeitsplaetze"],
    internet: ["provider", "anschluss", "bandbreite", "oeffentliche_ip", "kundennummer"],
    lan: ["netz", "gateway", "dns", "dhcp", "domaene"],
    vlans: ["vlan_id", "name", "netz", "zweck"],
    wlans: ["ssid", "vlan"],
    zugaenge: ["adresse", "benutzer"],
    schraenke: ["name", "height_u"],
    geraete: ["name", "modell", "ip", "he"],
  };
  const ADD_LABEL = { kontakte: "Ansprechpartner", standorte: "Standort", vlans: "VLAN", wlans: "WLAN", zugaenge: "Zugang", schraenke: "Schrank", geraete: "Gerät" };
  const COUNT_LABEL = {
    kontakte: "Ansprechpartner", standorte: "Standorte", vlans: "VLANs", wlans: "WLANs", zugaenge: "Zugänge", schraenke: "Schränke", geraete: "Geräte", monitore: "Überwachungen",
  };
  const ITEM_STATE = {
    ok: { cls: "st-ok", text: "✓ erledigt" },
    fehler: { cls: "st-crit", text: "✕ fehlgeschlagen" },
    offen: { cls: "st-warn", text: "! offen" },
    verworfen: { cls: "", text: "verworfen" },
  };

  let S = null; // Zustand der geöffneten Seite
  let listenersBound = false;

  const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  const list = (v) => (Array.isArray(v) ? v : []);
  const esc = (v) => escapeHtml(String(v === undefined || v === null ? "" : v));
  const idOf = (path) => `st-${path.replace(/[^a-z0-9]+/gi, "-")}`;
  const hasAny = (row, keys) => keys.some((k) => str(obj(row)[k]) !== "");
  const timeLabel = (d) => d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  const nav = () => window.dokuNav;

  // --- Zugriff auf den payload per Pfad ("kunde.name", "netzwerk.0.lan.netz") ------------------------
  function getP(path) {
    return path.split(".").reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), S.payload);
  }
  function setP(path, value) {
    const parts = path.split(".");
    let cur = S.payload;
    parts.slice(0, -1).forEach((k, i) => {
      if (cur[k] === undefined || cur[k] === null || typeof cur[k] !== "object") cur[k] = /^\d+$/.test(parts[i + 1]) ? [] : {};
      cur = cur[k];
    });
    cur[parts[parts.length - 1]] = value;
  }
  const arr = (path) => {
    let a = getP(path);
    if (!Array.isArray(a)) { setP(path, []); a = getP(path); }
    return a;
  };

  // --- Geheimnisse: Pfade wie auf dem Server (starter-fields.js secretPaths) ---------------------------
  function secretRows() {
    const out = [];
    list(S.payload.zugaenge).forEach((row, i) => out.push([row, `zugaenge.${i}.passwort`]));
    list(S.payload.netzwerk).forEach((n, i) => list(obj(n).wlans).forEach((row, j) => out.push([row, `netzwerk.${i}.wlans.${j}.passwort`])));
    return out;
  }
  // Zeilen einfügen/entfernen verschiebt Indizes: die Passwörter wandern mit ihrer Zeile.
  function keepingSecrets(mutate) {
    secretRows().forEach(([row, path]) => { if (S.secrets[path] !== undefined) row.__pw = S.secrets[path]; });
    mutate();
    const next = {};
    secretRows().forEach(([row, path]) => {
      if (row.__pw !== undefined && row.__pw !== "") next[path] = row.__pw;
      delete row.__pw;
    });
    S.secrets = next;
  }

  // --- Ausgangszustand ------------------------------------------------------------------------------
  const emptyNetwork = (standortIndex) => ({ standortIndex, internet: {}, lan: {}, vlans: [], wlans: [] });

  function emptyPayload(query) {
    const p = {
      kunde: { status: "aktiv" },
      kontakte: [{ portal: "none" }],
      einladungen: false,
      standorte: [{ firmenadresse: true }],
      netzwerk: [emptyNetwork(0)],
      zugaenge: ((sec("zugaenge") || {}).rowsSuggest || []).map((r) => ({ ...r })),
      schraenke: [],
      geraete: [],
      vertrag: { vertrag: "", sla: "standard", gruppe: "", rmmPaket: false, monitore: false },
    };
    const name = query && query.get("name");
    if (name) p.kunde.name = name.slice(0, 200);
    const central = query && query.get("uebernehmen");
    if (central) p.uebernehmen = central;
    return p;
  }

  // Fehlende Teile ergänzen (ein Entwurf kann älter sein oder vom Import stammen), ohne etwas zu verändern.
  function completePayload() {
    const p = S.payload;
    ["kunde", "vertrag"].forEach((k) => { if (!p[k] || typeof p[k] !== "object") p[k] = {}; });
    ["kontakte", "standorte", "netzwerk", "zugaenge", "schraenke", "geraete"].forEach((k) => { if (!Array.isArray(p[k])) p[k] = []; });
    if (!p.kunde.status) p.kunde.status = "aktiv";
    if (!p.standorte.length) p.standorte.push({ firmenadresse: true });
    if (!p.kontakte.length) p.kontakte.push({ portal: "none" });
    p.schraenke.forEach((r) => { if (str(r.standortIndex) === "") r.standortIndex = "0"; });
    p.standorte.forEach((_, i) => netIndex(i));
  }

  // Netzwerk-Eintrag eines Standorts (Index in payload.netzwerk); fehlt er, wird er angelegt.
  function netIndex(standort) {
    const a = arr("netzwerk");
    let idx = a.findIndex((n) => n && Number(n.standortIndex) === standort);
    if (idx < 0) {
      a.push(emptyNetwork(standort));
      idx = a.length - 1;
    }
    const n = a[idx];
    ["internet", "lan"].forEach((k) => { if (!n[k] || typeof n[k] !== "object") n[k] = {}; });
    ["vlans", "wlans"].forEach((k) => { if (!Array.isArray(n[k])) n[k] = []; });
    return idx;
  }

  // --- Zugriffsrechte / Sperren -----------------------------------------------------------------------
  const secretsLocked = () => !S.caps.secretsEdit;

  // --- Stand je Abschnitt ---------------------------------------------------------------------------------
  function sectionState(key) {
    const p = S.payload;
    const used = (rows, keys) => list(rows).filter((r) => hasAny(r, keys));
    const done = { word: "fertig", glyph: "✓" };
    const part = { word: "teilweise", glyph: "" };
    const empty = { word: "leer", glyph: "" };
    if (key === "pruefen") {
      if (!S.validation) return { word: "offen", glyph: "" };
      return S.validation.errors.length ? { word: `${S.validation.errors.length} Fehler`, glyph: "✕" } : { word: "ok", glyph: "✓" };
    }
    if (key === "kunde") {
      if (str(p.kunde.name)) return done;
      return hasAny(p.kunde, ["kurzname", "branche", "telefon", "email", "website", "debitorennummer", "notizen"]) ? part : empty;
    }
    if (key === "kontakte") {
      const rows = used(p.kontakte, USED.kontakte);
      if (!rows.length) return empty;
      return rows.every((r) => str(r.name) && str(r.email)) ? done : part;
    }
    if (key === "netzwerk") {
      const nets = list(p.netzwerk);
      const any = nets.some((n) => hasAny(n.internet, USED.internet) || hasAny(n.lan, USED.lan) || list(n.vlans).some((v) => hasAny(v, USED.vlans)) || list(n.wlans).some((w) => hasAny(w, USED.wlans)));
      if (!any) return empty;
      return nets.every((n) => !hasAny(n.lan, USED.lan) || (str(obj(n.lan).netz) && str(obj(n.lan).gateway))) ? done : part;
    }
    if (key === "zugaenge") {
      // Wie der Server (starter-validate): vorgeschlagene Zeilen mit nur „Wofür“ zählen nicht, ein Passwort schon.
      const rows = list(p.zugaenge).filter((r, i) => hasAny(r, USED.zugaenge) || str(S.secrets[`zugaenge.${i}.passwort`]));
      if (!rows.length) return empty;
      return rows.every((r) => str(r.wofuer)) ? done : part;
    }
    if (key === "standorte" || key === "schraenke" || key === "geraete") {
      const rows = used(p[key], USED[key]);
      if (!rows.length) return empty;
      return rows.every((r) => str(r.name)) ? done : part;
    }
    if (key === "vertrag") {
      const v = p.vertrag;
      return str(v.vertrag) || v.rmmPaket === true || v.monitore === true || str(v.gruppe) ? done : empty;
    }
    return empty;
  }

  const stateHtml = (st) => `${st.glyph ? `<span aria-hidden="true">${st.glyph}</span> ` : ""}${esc(st.word)}`;

  function navHtml() {
    const items = F().map((s, i) => ({ key: s.key, label: s.title, n: i + 1 }));
    items.push({ key: "pruefen", label: "Prüfen & anlegen", n: items.length + 1 });
    return `<nav class="side-nav" aria-label="Abschnitte"><div class="side-nav-group">${items
      .map((it) => {
        return `<a class="side-nav-link" href="#/kunde-einrichten" data-goto="${it.key}"${S.active === it.key ? ` aria-current="page"` : ""}>${it.n} · ${esc(it.label)}
          <span class="side-nav-count" data-state="${it.key}">${stateHtml(sectionState(it.key))}</span></a>`;
      })
      .join("")}</div></nav>`;
  }
  function refreshNavStates() {
    document.querySelectorAll("[data-state]").forEach((el) => {
      el.innerHTML = stateHtml(sectionState(el.dataset.state));
    });
  }

  // --- Felder -----------------------------------------------------------------------------------------------
  function optionsFor(f) {
    if (f.optionsFrom === "standorte") {
      return list(S.payload.standorte).map((s, i) => ({ value: String(i), label: `${i + 1} · ${str(obj(s).name) || `Standort ${i + 1}`}` }));
    }
    if (f.optionsFrom === "schraenke") {
      return list(S.payload.schraenke).map((s, i) => ({ value: String(i), label: `${i + 1} · ${str(obj(s).name) || `Schrank ${i + 1}`}` })).filter((_, i) => hasAny(S.payload.schraenke[i], USED.schraenke));
    }
    if (f.optionsFrom === "kundengruppen") return S.groups.map((g) => ({ value: String(g.id), label: g.name }));
    return f.options || [];
  }

  function controlHtml(path, f, row, opts = {}) {
    const id = idOf(path);
    const value = obj(row)[f.key];
    const label = opts.ariaLabel || f.label;
    const locked = !!opts.locked;
    const dis = locked ? " disabled" : "";
    const aria = opts.table ? ` aria-label="${esc(label)}"` : "";
    const invalid = S.errorPaths.has(path) ? ` aria-invalid="true"` : "";
    // Bedeutung eines leeren Feldes steht als Hinweis unter dem Feld (f.hint), nicht im Platzhalter (AX-02).
    const desc = f.hint && !opts.table ? ` aria-describedby="${id}-hint"` : "";
    if (f.type === "secret") {
      const v = S.secrets[path] === undefined ? "" : S.secrets[path];
      if (locked) return `<input id="${id}" type="password" class="mono" value="" disabled${aria} placeholder="gesperrt">`;
      return passwordInputHtml(id, path, v);
    }
    if (f.type === "checkbox") {
      return `<label class="check"><input type="checkbox" data-p="${esc(path)}"${value === true || value === "true" ? " checked" : ""}${dis}> ${esc(f.label)}</label>`;
    }
    if (f.type === "select") {
      const options = optionsFor(f);
      const emptyOpt = f.emptyLabel !== undefined ? `<option value="">${esc(f.emptyLabel)}</option>` : "";
      const cur = value === undefined || value === null ? "" : String(value);
      const body = options.map((o) => `<option value="${esc(o.value)}"${String(o.value) === cur ? " selected" : ""}>${esc(o.label)}</option>`).join("");
      const ref = f.optionsFrom === "standorte" || f.optionsFrom === "schraenke" ? ` data-ref="${f.optionsFrom}"${f.emptyLabel !== undefined ? ` data-empty="${esc(f.emptyLabel)}"` : ""}` : "";
      return `<select id="${id}" data-p="${esc(path)}"${ref}${aria}${dis}${invalid}>${emptyOpt}${body}</select>`;
    }
    if (f.type === "textarea") {
      return `<textarea id="${id}" data-p="${esc(path)}" rows="3" placeholder="${esc(f.placeholder || "")}"${aria}${desc}${dis}>${esc(value)}</textarea>`;
    }
    const type = ["email", "tel", "number"].includes(f.type) ? f.type : "text";
    const extra = f.type === "number" ? ` inputmode="numeric" min="0"` : "";
    const listAttr = f.suggest ? ` list="${id}-list"` : "";
    const dl = f.suggest ? `<datalist id="${id}-list">${f.suggest.map((s) => `<option value="${esc(s)}">`).join("")}</datalist>` : "";
    return `<input id="${id}" type="${type}" data-p="${esc(path)}" value="${esc(value)}" placeholder="${esc(f.placeholder || "")}" autocomplete="off"${extra}${aria}${desc}${dis}${invalid}>${dl}`;
  }

  function fieldHtml(path, f, row, opts = {}) {
    if (f.showIf && Object.entries(f.showIf).some(([k, v]) => str(obj(S.payload[opts.section])[k]) !== v)) return "";
    const control = controlHtml(path, f, row, opts);
    if (f.type === "checkbox") return `<div class="field">${control}</div>`;
    return `<div class="field"><label for="${idOf(path)}">${esc(f.label)}${f.required ? ` <span aria-hidden="true">*</span><span class="sr-only">(Pflicht)</span>` : ""}</label>${control}${f.hint ? `<span class="hint" id="${idOf(path)}-hint">${esc(f.hint)}</span>` : ""}</div>`;
  }

  const removeIcon = stackIcon("close", 16);

  function tableHtml({ arrPath, fields, key, group, caption, lockSecrets }) {
    const rows = arr(arrPath);
    if (!rows.length) rows.push({});
    const cols = fields.map((f) => f.key).join(",");
    const head = fields.map((f) => `<th scope="col">${esc(f.label)}</th>`).join("");
    const body = rows
      .map((row, i) => {
        const cells = fields
          .map((f) => {
            const path = `${arrPath}.${i}.${f.key}`;
            const locked = f.type === "secret" && lockSecrets;
            return `<td data-label="${esc(f.label)}">${controlHtml(path, f, row, { table: true, locked, ariaLabel: `${f.label}, Zeile ${i + 1}` })}</td>`;
          })
          .join("");
        return `<tr>${cells}<td data-label="Zeile"><button type="button" class="btn-icon" data-remove="${esc(arrPath)}" data-index="${i}" aria-label="${esc(caption)} ${i + 1} entfernen" title="Zeile entfernen">${removeIcon}</button></td></tr>`;
      })
      .join("");
    return `<div class="table-wrap"><table class="data-table is-compact is-cards starter-table" data-arr="${esc(arrPath)}" data-sec="${esc(key)}" data-group="${esc(group || "")}" data-cols="${esc(cols)}">
      <caption class="sr-only">${esc(caption)}</caption>
      <thead><tr>${head}<th scope="col"><span class="sr-only">Zeile entfernen</span></th></tr></thead>
      <tbody>${body}</tbody></table></div>
      <div class="actions"><button type="button" class="btn btn-ghost btn-sm" data-add="${esc(arrPath)}">+ ${esc(ADD_LABEL[group || key])}</button></div>`;
  }

  const lockNote = (text, perm) => `<div class="callout callout-warn" role="note"${perm ? ` data-permission="${perm}"` : ""}><strong>Gesperrt.</strong> ${text}</div>`;

  function sectionBody(s) {
    const p = S.payload;
    if (s.key === "kunde") {
      return `<div class="form-grid">${s.fields.map((f) => fieldHtml(`kunde.${f.key}`, f, p.kunde, { section: "kunde" })).join("")}</div>
        <div id="starter-name-hint" role="status" aria-live="polite">${nameHintHtml()}</div>`;
    }
    if (s.key === "kontakte") {
      const sw = s.switches[0];
      return `${tableHtml({ arrPath: "kontakte", fields: s.fields, key: "kontakte", caption: "Ansprechpartner" })}
        <div class="field"><label class="check"><input type="checkbox" data-p="einladungen"${p.einladungen === true ? " checked" : ""}> ${esc(sw.label)}</label></div>
        <p class="muted">Eingeladen wird nur, wer Portal-Zugang und eine E-Mail hat. Verschickt wird im Kundenstamm, mit einem Klick auf der Ergebnisseite.</p>`;
    }
    if (s.key === "standorte") {
      const blocks = p.standorte
        .map((row, i) => {
          const fields = s.fields
            .map((f) => fieldHtml(`standorte.${i}.${f.key}`, f, row, { section: "standorte" }))
            .join("");
          return `<div class="starter-repeat" role="group" aria-label="Standort ${i + 1}">
            <div class="starter-repeat-head"><strong>Standort ${i + 1}</strong>
              ${p.standorte.length > 1 ? `<button type="button" class="btn-icon" data-remove="standorte" data-index="${i}" aria-label="Standort ${i + 1} entfernen" title="Standort entfernen">${removeIcon}</button>` : ""}</div>
            <div class="form-grid">${fields}</div></div>`;
        })
        .join("");
      return `${blocks}<div class="actions"><button type="button" class="btn btn-ghost btn-sm" data-add="standorte">+ Standort</button></div>
        <p class="muted">Der Standort mit dem Haken „ist Firmenadresse“ liefert auch die Adresse für den Kundenstamm.</p>`;
    }
    if (s.key === "netzwerk") return netzwerkBody(s);
    if (s.key === "zugaenge") {
      const locked = secretsLocked();
      return `${locked ? lockNote(`Dir fehlt das Recht „Passwörter ändern“. Zugänge lassen sich hier nicht eintragen; sie ergänzt jemand mit dem Recht. ${askAdminHtml()}`, "doku.secrets-edit") : ""}
        <fieldset class="fieldset-plain"${locked ? " disabled" : ""}>${tableHtml({ arrPath: "zugaenge", fields: s.fields, key: "zugaenge", caption: "Zugang", lockSecrets: locked })}</fieldset>`;
    }
    if (s.key === "schraenke") return tableHtml({ arrPath: "schraenke", fields: s.fields, key: "schraenke", caption: "Schrank" });
    if (s.key === "geraete") return tableHtml({ arrPath: "geraete", fields: s.fields, key: "geraete", caption: "Gerät" });
    if (s.key === "vertrag") {
      const noEnroll = !S.caps.enrollment;
      const grid = s.fields
        .filter((f) => f.type !== "checkbox")
        .map((f) => fieldHtml(`vertrag.${f.key}`, f, p.vertrag, { section: "vertrag" }))
        .join("");
      const checks = s.fields
        .filter((f) => f.type === "checkbox")
        .map((f) => `<div class="field">${controlHtml(`vertrag.${f.key}`, f, p.vertrag, { locked: f.key === "rmmPaket" && noEnroll })}</div>`)
        .join("");
      return `<div class="form-grid">${grid}</div><div class="form-grid">${checks}</div>
        ${noEnroll ? lockNote("Das Agent-Paket braucht das Recht „RMM-Zugänge verwalten“.") : ""}`;
    }
    return "";
  }

  const standortName = (i) => str(obj(S.payload.standorte[i]).name) || `Standort ${i + 1}`;

  function netzwerkBody(s) {
    const stand = S.payload.standorte;
    if (S.netIdx >= stand.length) S.netIdx = 0;
    const idx = S.netIdx;
    const switcher = stand.length > 1
      ? `<div class="segmented" role="group" aria-label="Standort wählen">${stand
          .map((_, i) => `<button type="button" class="seg-btn${i === idx ? " is-active" : ""}" data-net="${i}" aria-pressed="${i === idx}">${esc(standortName(i))}</button>`)
          .join("")}</div>`
      : `<div class="callout">Standort: <strong id="starter-net-name">${esc(standortName(0))}</strong></div>`;
    const ni = netIndex(idx);
    const groups = s.groups
      .map((g) => {
        const base = `netzwerk.${ni}.${g.key}`;
        if (g.kind === "form") {
          return `<h3>${esc(g.title)}</h3><div class="form-grid">${g.fields.map((f) => fieldHtml(`${base}.${f.key}`, f, S.payload.netzwerk[ni][g.key], { section: "netzwerk" })).join("")}</div>`;
        }
        const locked = g.key === "wlans" && secretsLocked();
        return `<h3>${esc(g.title)}</h3>${locked ? lockNote("WLAN-Passwörter brauchen das Recht „Passwörter ändern“.") : ""}${tableHtml({ arrPath: base, fields: g.fields, key: "netzwerk", group: g.key, caption: g.key === "vlans" ? "VLAN" : "WLAN", lockSecrets: locked })}`;
      })
      .join("");
    return `${switcher}${groups}`;
  }

  function sectionHtml(s) {
    const body = sectionBody(s);
    return `<h2 tabindex="-1">${F().indexOf(s) + 1} · ${esc(s.title)}</h2><p class="muted measure">${esc(s.lead || "")}</p>${body}`;
  }
  const renderSection = (key) => {
    const el = document.getElementById(`starter-sec-${key}`);
    const s = sec(key);
    if (!el || !s) return;
    el.innerHTML = sectionHtml(s);
    wirePasswordInputs(el);
  };

  // --- Namensprüfung (Bestehenden Kunden übernehmen) ---------------------------------------------------------
  const existingLabel = (ex) => `„${esc(ex.name)}“${ex.number ? ` (${esc(ex.number)})` : ""}`;

  function nameHintHtml() {
    const p = S.payload;
    const ex = S.existing;
    if (str(p.uebernehmen)) {
      const who = ex && ex.id === p.uebernehmen ? existingLabel(ex) : "den bestehenden Kunden";
      return `<div class="callout callout-ok"><strong>✓ Übernimmt ${who}.</strong> Leere Felder im Kundenstamm werden ergänzt, nichts wird überschrieben${ex && ex.status === "interessent" ? "; der Interessent wird zum aktiven Kunden" : ""}.
        <button type="button" class="btn btn-ghost btn-sm" data-takeover="off">Doch neu anlegen</button></div>`;
    }
    if (ex) {
      return `<div class="callout callout-warn"><strong>! Diesen Kunden gibt es schon:</strong> ${existingLabel(ex)}${ex.status === "interessent" ? ", Interessent" : ""}.
        Übernehmen ergänzt ihn, statt einen zweiten anzulegen — oder ändere den Namen.
        <button type="button" class="btn btn-secondary btn-sm" data-takeover="on">Bestehenden Kunden übernehmen</button></div>`;
    }
    return "";
  }
  const showNameHint = () => {
    const el = document.getElementById("starter-name-hint");
    if (el) el.innerHTML = nameHintHtml();
  };
  async function checkName() {
    const name = str(getP("kunde.name"));
    const mine = ++S.nameSeq;
    if (!name) {
      S.existing = null;
      return showNameHint();
    }
    try {
      const { existing } = await api(`/api/starter/check-name?name=${encodeURIComponent(name)}`);
      if (mine !== S.nameSeq) return;
      S.existing = existing || null;
      // Wer übernimmt, aber den Namen auf einen anderen Kunden geändert hat, übernimmt nicht mehr still.
      if (str(S.payload.uebernehmen) && (!existing || existing.id !== S.payload.uebernehmen)) {
        delete S.payload.uebernehmen;
        scheduleSave();
      }
    } catch {
      if (mine === S.nameSeq) S.existing = null;
    }
    showNameHint();
  }
  const scheduleNameCheck = () => {
    clearTimeout(S.nameTimer);
    S.nameTimer = setTimeout(checkName, NAME_CHECK_MS);
  };

  // --- Speichern (Autosave) ---------------------------------------------------------------------------------------
  function setSaveState(text) {
    const el = document.getElementById("starter-saved");
    if (el) el.textContent = text;
  }
  function scheduleSave() {
    if (!S || S.locked) return;
    S.dirty = true;
    setSaveState("Änderungen noch nicht gespeichert …");
    clearTimeout(S.saveTimer);
    S.saveTimer = setTimeout(() => save(), AUTOSAVE_MS);
  }
  async function save() {
    const st = S;
    if (!st || st.locked || !st.dirty) return true;
    clearTimeout(st.saveTimer);
    if (st.saving) { st.again = true; return st.saving; }
    st.saving = (async () => {
      try {
        st.dirty = false;
        if (!st.id) {
          const r = await api("/api/starter/drafts", { method: "POST", body: JSON.stringify({ payload: st.payload, secrets: st.secrets }) });
          st.id = r.id;
          st.version = r.version;
          if (S === st) history.replaceState(null, "", nav().starterHref(st.id));
        } else {
          const body = JSON.stringify({ payload: st.payload, secrets: st.secrets, version: st.version });
          const r = await api(`/api/starter/drafts/${st.id}`, { method: "PUT", body });
          st.version = r.version;
        }
        if (S === st) setSaveState(`Entwurf gespeichert · ${timeLabel(new Date())}`);
        return true;
      } catch (err) {
        st.dirty = true;
        if (err.status === 409) {
          st.locked = true;
          clearTimeout(st.saveTimer);
          if (S === st) setSaveState("Entwurf nicht gespeichert — er wurde an anderer Stelle geändert.");
          const reload = await stackDialog.confirm(
            `${err.message}\n\nDer Entwurf wurde in einem anderen Tab oder Fenster geändert oder ist schon angelegt. Neu laden zeigt den aktuellen Stand; deine ungespeicherten Änderungen hier gehen dann verloren.`,
            { title: "Entwurf geändert", confirmLabel: "Neu laden" }
          );
          if (reload && S === st) route();
          return false;
        }
        if (S === st) setSaveState(`Speichern fehlgeschlagen: ${err.message} — wird bei der nächsten Änderung erneut versucht.`);
        return false;
      } finally {
        st.saving = null;
        if (st.again) { st.again = false; scheduleSave(); }
      }
    })();
    return st.saving;
  }
  async function flush() {
    if (!S) return true;
    if (S.saving) await S.saving;
    return save();
  }
  // Ein noch nie gespeicherter Entwurf wird jetzt angelegt; true, sobald er eine ID hat.
  async function ensureSaved() {
    if (!S.id) S.dirty = true;
    return (await flush()) && !!S.id;
  }

  // --- Eingaben ------------------------------------------------------------------------------------------------------
  function onInput(e) {
    if (!S) return;
    const el = e.target;
    if (!el || !el.closest) return;
    // Passwortfeld: Wert über den gemeinsamen Helfer lesen (leer + „unverändert“ heißt: nichts senden).
    if (el.name && el.closest(".input-with-actions")) {
      const v = secretBodyValue(document.getElementById("starter-root"), el.name);
      if (v !== undefined) S.secrets[el.name] = v;
      return scheduleSave();
    }
    const path = el.dataset && el.dataset.p;
    if (!path) return;
    setP(path, el.type === "checkbox" ? el.checked : el.value);
    if (el.type === "checkbox" && /^standorte\.\d+\.firmenadresse$/.test(path) && el.checked) {
      S.payload.standorte.forEach((row, i) => { if (`standorte.${i}.firmenadresse` !== path) row.firmenadresse = false; });
      renderSection("standorte");
    }
    if (el.getAttribute("aria-invalid")) { el.removeAttribute("aria-invalid"); S.errorPaths.delete(path); }
    if (path === "kunde.name") scheduleNameCheck();
    if (path === "vertrag.vertrag" && e.type === "change") renderSection("vertrag");
    refreshNavStates();
    scheduleSave();
  }
  // Bezeichnungen, die in Listen anderer Abschnitte stehen (Standort-Auswahl, Schrank-Auswahl, Netzwerk-Umschalter),
  // an Ort und Stelle nachziehen — nichts wird neu gezeichnet, ein Fokus geht nicht verloren.
  function refreshRefs() {
    document.querySelectorAll("select[data-ref]").forEach((sel) => {
      const cur = sel.value;
      const empty = sel.dataset.empty !== undefined ? `<option value="">${esc(sel.dataset.empty)}</option>` : "";
      sel.innerHTML = empty + optionsFor({ optionsFrom: sel.dataset.ref }).map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("");
      sel.value = cur;
    });
    document.querySelectorAll("[data-net]").forEach((b) => { b.textContent = standortName(Number(b.dataset.net)); });
    const strong = document.getElementById("starter-net-name");
    if (strong) strong.textContent = standortName(S.netIdx);
  }
  // Auswahl- und Namensfelder, von denen andere Abschnitte Listen ziehen: erst beim Verlassen neu zeichnen.
  function onChange(e) {
    const path = e.target && e.target.dataset && e.target.dataset.p;
    if (!path) return;
    if (/^(standorte|schraenke)\.\d+\.(name|height_u)$/.test(path)) refreshRefs();
    if (path === "vertrag.vertrag") renderSection("vertrag");
  }

  // Schrank-/Standort-Verweise nach dem Entfernen einer Zeile nachziehen: größere Indizes rücken auf, Verweise auf
  // die entfernte Zeile werden geleert.
  function shiftRef(value, removed) {
    const s = str(value);
    if (!/^\d+$/.test(s)) return value;
    const n = Number(s);
    if (n === removed) return "";
    return n > removed ? String(n - 1) : value;
  }
  function removeRow(arrPath, index) {
    keepingSecrets(() => {
      arr(arrPath).splice(index, 1);
      if (arrPath === "standorte") {
        const nets = arr("netzwerk");
        const at = nets.findIndex((n) => Number(n.standortIndex) === index);
        if (at >= 0) nets.splice(at, 1);
        nets.forEach((n) => { if (Number(n.standortIndex) > index) n.standortIndex = Number(n.standortIndex) - 1; });
        arr("schraenke").forEach((r) => { r.standortIndex = shiftRef(r.standortIndex, index); });
        if (S.netIdx >= index && S.netIdx > 0) S.netIdx -= 1;
        completePayload();
      }
      if (arrPath === "schraenke") arr("geraete").forEach((r) => { r.schrankIndex = shiftRef(r.schrankIndex, index); });
    });
  }

  function newRow(arrPath) {
    if (arrPath === "kontakte") return { portal: "none" };
    if (arrPath === "schraenke") return { standortIndex: "0" };
    return {};
  }

  async function onClick(e) {
    if (!S) return;
    const btn = e.target.closest && e.target.closest("button, a[data-goto]");
    if (!btn) return;
    if (btn.classList.contains("pw-generate-btn")) {
      const input = document.getElementById(btn.dataset.target);
      if (input) onInput({ target: input });
      return;
    }
    if (btn.dataset.goto) {
      e.preventDefault();
      return goTo(btn.dataset.goto);
    }
    if (btn.dataset.add) {
      const a = arr(btn.dataset.add);
      a.push(newRow(btn.dataset.add));
      if (btn.dataset.add === "standorte") { netIndex(a.length - 1); renderSection("netzwerk"); renderSection("schraenke"); }
      const key = btn.dataset.add.startsWith("netzwerk") ? "netzwerk" : btn.dataset.add;
      renderSection(key);
      const last = document.querySelector(`#starter-sec-${key} [data-arr="${btn.dataset.add}"] tbody tr:last-child input, #starter-sec-${key} [data-arr="${btn.dataset.add}"] tbody tr:last-child select`);
      if (last) last.focus();
      refreshNavStates();
      return scheduleSave();
    }
    if (btn.dataset.remove) {
      removeRow(btn.dataset.remove, Number(btn.dataset.index));
      ["standorte", "netzwerk", "schraenke", "geraete", "zugaenge", "kontakte"].forEach(renderSection);
      refreshNavStates();
      return scheduleSave();
    }
    if (btn.dataset.net !== undefined) {
      S.netIdx = Number(btn.dataset.net);
      return renderSection("netzwerk");
    }
    if (btn.dataset.takeover) {
      if (btn.dataset.takeover === "on" && S.existing) S.payload.uebernehmen = S.existing.id;
      else delete S.payload.uebernehmen;
      showNameHint();
      return scheduleSave();
    }
    if (btn.id === "starter-import") return document.getElementById("starter-file").click();
    if (btn.id === "starter-validate") return runValidate(true);
    if (btn.id === "starter-commit") return runCommit();
    if (btn.dataset.fixSection) return goTo(btn.dataset.fixSection);
  }

  // Tab-getrennte Zeilen (aus Excel) in eine Tabelle einfügen: ab dem Feld, in dem der Cursor steht.
  function onPaste(e) {
    if (!S) return;
    const el = e.target;
    const table = el && el.closest && el.closest("table.starter-table");
    if (!table) return;
    const text = (e.clipboardData && e.clipboardData.getData("text")) || "";
    if (!/[\t\n]/.test(text.replace(/\n$/, ""))) return; // einzelner Wert: normales Einfügen
    e.preventDefault();
    const cols = table.dataset.cols.split(",");
    const arrPath = table.dataset.arr;
    const s = sec(table.dataset.sec);
    const fields = table.dataset.group ? s.groups.find((g) => g.key === table.dataset.group).fields : s.fields;
    const rowEl = el.closest("tr");
    const startRow = [...table.tBodies[0].rows].indexOf(rowEl);
    const startCol = [...rowEl.cells].findIndex((td) => td.contains(el));
    const lines = text.replace(/\r/g, "").replace(/\n+$/, "").split("\n");
    const rows = arr(arrPath);
    lines.forEach((line, li) => {
      while (rows.length <= startRow + li) rows.push(newRow(arrPath));
      line.split("\t").forEach((cell, ci) => {
        const f = fields.find((x) => x.key === cols[startCol + ci]);
        if (!f) return;
        const v = cell.trim();
        const path = `${arrPath}.${startRow + li}.${f.key}`;
        if (f.type === "secret") {
          if (!secretsLocked() && v) S.secrets[path] = v;
        } else if (f.type === "select") {
          const o = optionsFor(f).find((x) => str(x.value).toLowerCase() === v.toLowerCase() || str(x.label).toLowerCase() === v.toLowerCase());
          if (o) rows[startRow + li][f.key] = o.value;
        } else {
          rows[startRow + li][f.key] = v;
        }
      });
    });
    renderSection(table.dataset.sec);
    refreshNavStates();
    scheduleSave();
  }

  // --- Excel-Mappe vorbefüllen (Task 9) ---------------------------------------------------------------
  // Der Server liest die Mappe (derselbe Parser wie der Gesamt-Import) und ERGÄNZT den gespeicherten Entwurf:
  // Geräte und Zugänge werden angehängt, Netzkopf nur in leere Felder. Danach zeigt die Seite den neuen Stand.
  async function importWorkbook(file) {
    if (!file) return;
    if (!(await ensureSaved())) return;
    const form = new FormData();
    form.append("file", file);
    try {
      const res = await fetchRaw(`/api/starter/drafts/${S.id}/import-workbook`, { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw friendlyFetchError.httpError(res, data);
      S.payload = obj(data.payload);
      S.secrets = obj(data.secrets);
      S.version = data.version;
      S.validation = null;
      completePayload();
      F().forEach((s) => renderSection(s.key));
      showValidation();
      refreshNavStates();
      setSaveState(`Aus Excel-Mappe vorbefüllt und gespeichert · ${timeLabel(new Date())}`);
      const a = obj(data.added);
      const skipped = list(data.skippedSheets);
      const lines = [`${a.geraete || 0} Geräte, ${a.zugaenge || 0} Zugänge und ${a.netzwerk || 0} Netzwerkangaben übernommen — vorhandene Eingaben blieben unverändert.`];
      if (a.passwoerterOhneRecht) lines.push(`${a.passwoerterOhneRecht} Passwörter nicht übernommen: dafür fehlt dir das Recht „Passwörter ändern“.`);
      if (skipped.length) lines.push(`Nicht übernommen: ${skipped.map((x) => `Blatt „${x.sheet}“ (${x.reason})`).join("; ")}.`);
      const note = document.getElementById("starter-import-note");
      if (note) note.innerHTML = `<div class="callout callout-ok"><strong>✓ Mappe gelesen.</strong><ul class="starter-issues">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`;
    } catch (err) {
      stackDialog.error(err.message);
    }
  }

  // --- Navigation in der Seite ------------------------------------------------------------------------------------------
  function setActive(key) {
    S.active = key;
    document.querySelectorAll("[data-goto]").forEach((a) => {
      if (a.dataset.goto === key) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }
  function goTo(key) {
    const el = document.getElementById(`starter-sec-${key}`);
    if (!el) return;
    setActive(key);
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    const h = el.querySelector("h2");
    if (h) h.focus({ preventScroll: true });
    if (key === "pruefen") runValidate(false);
  }
  function observeSections() {
    if (!("IntersectionObserver" in window)) return;
    if (S.observer) S.observer.disconnect();
    S.observer = new IntersectionObserver((entries) => {
      const hit = entries.filter((en) => en.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (hit) setActive(hit.target.id.replace("starter-sec-", ""));
    }, { rootMargin: "-15% 0px -70% 0px" });
    document.querySelectorAll("[data-starter-section]").forEach((el) => S.observer.observe(el));
  }

  // --- Prüfen und anlegen ---------------------------------------------------------------------------------------------------
  function sectionOfPath(path) {
    const head = String(path).split(".")[0];
    return sec(head) ? head : "kunde";
  }
  function markInvalid() {
    document.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
    S.errorPaths.forEach((path) => {
      const el = document.querySelector(`[data-p="${path}"]`);
      if (el) el.setAttribute("aria-invalid", "true");
    });
  }
  function issueRow(kind, i) {
    const glyph = kind === "error" ? "✕" : "!";
    const cls = kind === "error" ? "st-text st-crit" : "st-text st-warn";
    const word = kind === "error" ? "Fehler" : "Hinweis";
    return `<li><span class="${cls}"><span aria-hidden="true">${glyph}</span> ${word}:</span> ${esc(i.message)}
      <button type="button" class="btn btn-ghost btn-sm" data-fix-section="${esc(sectionOfPath(i.path))}">Zum Abschnitt</button></li>`;
  }
  function pruefenHtml() {
    const v = S.validation;
    const summary = v
      ? `<h3>Was entsteht</h3><ul class="starter-counts">${Object.keys(COUNT_LABEL)
          .map((k) => `<li><strong>${Number(obj(v.counts)[k]) || 0}</strong> ${esc(COUNT_LABEL[k])}</li>`)
          .join("")}</ul>
        ${v.errors.length ? `<div class="callout callout-danger" role="alert"><strong>✕ ${v.errors.length} Fehler.</strong> Solange Fehler bestehen, wird nichts angelegt.<ul class="starter-issues">${v.errors.map((i) => issueRow("error", i)).join("")}</ul></div>`
          : `<div class="callout callout-ok"><strong>✓ Keine Fehler.</strong> „Alles anlegen“ schreibt in Kundenstamm, Dokumentation, Tickets und Status.</div>`}
        ${v.warnings.length ? `<div class="callout callout-warn"><strong>! ${v.warnings.length} Hinweis${v.warnings.length === 1 ? "" : "e"}</strong> (kein Hindernis).<ul class="starter-issues">${v.warnings.map((i) => issueRow("warn", i)).join("")}</ul></div>` : ""}`
      : `<p class="muted">Noch nicht geprüft. „Prüfen“ zeigt, was entsteht und was noch fehlt — angelegt wird dabei nichts.</p>`;
    return `<h2 tabindex="-1">${F().length + 1} · Prüfen &amp; anlegen</h2>
      <p class="muted measure">Erst „Alles anlegen“ schreibt. Ein Fehler in der Dokumentation macht alles rückgängig; ein Fehler in einem anderen Dienst bleibt als Nacharbeit mit „Erneut versuchen“ stehen.</p>
      <div id="starter-validation" role="status" aria-live="polite">${summary}</div>
      <div class="actions">
        <button type="button" class="btn btn-secondary" id="starter-validate">Prüfen</button>
        <button type="button" class="btn btn-primary" id="starter-commit">Alles anlegen</button>
      </div>`;
  }
  function showValidation() {
    const el = document.getElementById("sec-pruefen-body");
    if (el) el.innerHTML = pruefenHtml();
    markInvalid();
    refreshNavStates();
  }
  function setValidation(errors, warnings, counts) {
    S.validation = { errors: list(errors), warnings: list(warnings), counts: obj(counts) };
    S.errorPaths = new Set(S.validation.errors.map((x) => x.path));
    showValidation();
  }
  async function runValidate(focus) {
    if (!(await ensureSaved())) return;
    try {
      const v = await api(`/api/starter/drafts/${S.id}/validate`, { method: "POST" });
      setValidation(v.errors, v.warnings, v.counts);
      if (focus) document.getElementById("starter-validation").scrollIntoView({ block: "nearest" });
    } catch (err) {
      stackDialog.error(err.message);
    }
  }

  async function runCommit() {
    const btn = document.getElementById("starter-commit");
    if (btn) btn.disabled = true;
    try {
      if (!str(S.payload.kunde.name)) {
        await runValidate(false);
        goTo("kunde");
        return;
      }
      S.dirty = true;
      if (!(await save())) return;
      const res = await api(`/api/starter/drafts/${S.id}/commit`, { method: "POST" });
      S.locked = true;
      clearTimeout(S.saveTimer);
      showResult(res);
    } catch (err) {
      await commitFailed(err);
    } finally {
      if (btn && document.body.contains(btn)) btn.disabled = false;
    }
  }
  async function commitFailed(err) {
    const d = obj(err.data);
    if (err.status === 422) {
      setValidation(d.errors, d.warnings, S.validation && S.validation.counts);
      return stackDialog.warn("Der Entwurf hat noch Fehler — nichts wurde angelegt. Die Fehler stehen unter „Prüfen & anlegen“.");
    }
    if (err.status === 403 && d.permission) {
      return stackDialog.error(`Dafür fehlt dir das Recht „${d.permission}“${d.section ? ` (Abschnitt ${d.section})` : ""}. Es wurde nichts angelegt.`);
    }
    // Abbruch nach dem zentralen Anlegen ohne gemerkte ID: der Name gehört schon einem Kunden — übernehmen anbieten.
    if (err.status === 409 && d.existing && d.existing.id) {
      const ex = d.existing;
      S.existing = ex;
      showNameHint();
      const yes = await stackDialog.confirm(
        `Im Kundenstamm gibt es schon „${ex.name}“${ex.number ? ` (${ex.number})` : ""}. Übernehmen ergänzt leere Felder und fügt alles Übrige hinzu; es wird nichts überschrieben.`,
        { title: "Kunde existiert schon", confirmLabel: "Übernehmen" }
      );
      if (yes) {
        S.payload.uebernehmen = ex.id;
        S.dirty = true;
        showNameHint();
        if (await save()) return runCommit();
      }
      return;
    }
    if (err.status === 503) return stackDialog.error(`${err.message}\n\nEs wurde nichts angelegt oder der Entwurf ist unverändert — du kannst es gleich noch einmal versuchen.`);
    return stackDialog.error(err.message);
  }

  // --- Ergebnisansicht ----------------------------------------------------------------------------------------------------------
  // Links der Dienste kommen absolut vom Server; die Adresse der Ziel-App wird über window.stack.url(slug) aufgelöst,
  // im selben Tab. Ziele in doku selbst bleiben Hash-Adressen.
  function appLink(link) {
    if (!link) return "";
    try {
      const u = new URL(link, window.location.href);
      const slug = u.hostname.split(".")[0];
      if (slug === "doku" || u.origin === window.location.origin) return u.hash || "#/";
      if (window.stack && typeof window.stack.url === "function") {
        const base = window.stack.url(slug);
        if (base) return `${String(base).replace(/\/$/, "")}${u.pathname === "/" ? "/" : u.pathname}${u.search}${u.hash}`;
      }
      return link;
    } catch {
      return "";
    }
  }
  function resultRowHtml(label, stateKey, message, linkHtml, actionsHtml) {
    const st = ITEM_STATE[stateKey] || ITEM_STATE.offen;
    return `<tr><th scope="row" data-label="Punkt">${esc(label)}</th>
      <td data-label="Stand"><span class="badge ${st.cls}">${st.text}</span></td>
      <td data-label="Meldung">${esc(message || "")}</td>
      <td data-label="Aktion"><div class="cluster">${linkHtml}${actionsHtml}</div></td></tr>`;
  }
  function resultHtml(res) {
    const c = obj(res.customer);
    const customersUrl = window.stack && window.stack.url ? window.stack.url("customers") : "";
    const items = list(res.items);
    const open = items.filter((i) => i.state !== "ok" && i.state !== "verworfen").length;
    const link = (href, text) => (href ? `<a class="btn btn-ghost btn-sm" href="${esc(href)}">${esc(text)}</a>` : "");
    const rows = [
      resultRowHtml("Kundenstamm", "ok", `${c.name || "Kunde"}${c.number ? `, Nr. ${c.number}` : ""} ${S.payload.uebernehmen ? "übernommen" : "angelegt"}`,
        customersUrl && c.centralId ? link(`${customersUrl}/#/kunden/${encodeURIComponent(c.centralId)}`, "Einrichtung im Kundenstamm öffnen") : "", ""),
      resultRowHtml("Dokumentation", "ok", "Standorte, Netzwerk, Zugänge, Schränke und Geräte gespeichert", c.localId ? link(`#/kunden/${c.localId}`, "Kunde öffnen") : "", ""),
      ...items.map((i) => {
        const actions = [
          i.state === "fehler" ? `<button type="button" class="btn btn-secondary btn-sm" data-retry="${esc(i.key)}">Erneut versuchen</button>` : "",
          i.state === "fehler" ? `<button type="button" class="btn btn-ghost btn-sm" data-dismiss="${esc(i.key)}">Verwerfen</button>` : "",
          // „offen“ = von Hand zu erledigen (Einladungen im Kundenstamm) — danach hier abhaken.
          i.state === "offen" ? `<button type="button" class="btn btn-ghost btn-sm" data-dismiss="${esc(i.key)}" data-done>Erledigt</button>` : "",
        ].join(" ");
        const href = appLink(i.link);
        const text = i.key === "einladungen" ? "Einladungen verschicken" : "Öffnen";
        return resultRowHtml(i.label || i.key, i.state, i.message, link(href, text), actions);
      }),
    ].join("");
    return `${pageHeadHtml({ crumbs: [["Kunden", "#/kunden"], ["Neuen Kunden einrichten", nav().starterHref()], open ? "Kunde angelegt — Nacharbeit offen" : "Kunde angelegt"], title: open ? "Kunde angelegt — Nacharbeit offen" : "Kunde angelegt", introHtml: `${open
          ? `${open} Punkt${open === 1 ? " ist" : "e sind"} noch nicht erledigt. Der Entwurf bleibt in der Liste, bis alles erledigt oder bewusst verworfen ist. Die eine Checkliste für alles, was bei diesem Kunden noch fehlt, ist die Karte „Einrichtung“ im Kundenstamm.`
          : "Alles ist angelegt. Der Entwurf ist gelöscht."}`, })}
      <section class="card" id="starter-result">
        <h2>Ergebnis</h2>
        <div class="table-wrap"><table class="data-table is-cards starter-table"><caption class="sr-only">Ergebnis je Punkt</caption>
          <thead><tr><th scope="col">Punkt</th><th scope="col">Stand</th><th scope="col">Meldung</th><th scope="col">Aktion</th></tr></thead>
          <tbody>${rows}</tbody></table></div>
        <div class="actions">
          ${c.localId ? `<a class="btn btn-primary" href="#/kunden/${esc(c.localId)}">Zur Dokumentation des Kunden</a>` : ""}
          <a class="btn btn-ghost" href="${nav().starterHref()}" data-new-starter>Weiteren Kunden einrichten</a>
        </div>
      </section>`;
  }
  function showResult(res) {
    S.result = res;
    view.innerHTML = `<div class="starter-page">${resultHtml(res)}</div>`;
    const root = document.getElementById("starter-result");
    root.addEventListener("click", async (e) => {
      const retry = e.target.closest("[data-retry]");
      const dismiss = e.target.closest("[data-dismiss]");
      if (!retry && !dismiss) return;
      const btn = retry || dismiss;
      const key = btn.dataset.retry || btn.dataset.dismiss;
      if (dismiss && dismiss.hasAttribute("data-done")) {
        const yes = await stackDialog.confirm("Hast du die Einladungen im Kundenstamm verschickt? Der Punkt gilt dann als erledigt.", { title: "Als erledigt markieren?", confirmLabel: "Erledigt" });
        if (!yes) return;
      } else if (dismiss) {
        const yes = await stackDialog.confirm("Dieser Punkt wird nicht nachgeholt und gilt als erledigt. Du kannst ihn später von Hand in der jeweiligen App einrichten.", { title: "Punkt verwerfen?", confirmLabel: "Verwerfen" });
        if (!yes) return;
      }
      btn.disabled = true;
      try {
        const next = await api(`/api/starter/drafts/${S.id}/${retry ? "retry" : "dismiss"}/${encodeURIComponent(key)}`, { method: "POST" });
        showResult(next);
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message);
      }
    });
    window.scrollTo(0, 0);
  }

  // --- Einstieg: Liste offener Entwürfe ---------------------------------------------------------------------------------------------------
  function draftsHtml() {
    if (!S.drafts.length) return "";
    const when = (iso) => (window.stackFormat && window.stackFormat.dateTime ? window.stackFormat.dateTime(iso) : new Date(iso).toLocaleString("de-DE"));
    const rows = S.drafts
      .map((d) => `<tr><th scope="row" data-label="Entwurf"><a class="row-link" href="${nav().starterHref(d.id)}">${esc(d.title || "Ohne Namen")}</a></th>
        <td data-label="Stand">${d.status === "nacharbeit" ? `<span class="badge st-warn">! Nacharbeit offen</span>` : `<span class="badge">Entwurf</span>`}</td>
        <td data-label="Zuletzt">${esc(when(d.updated_at))}</td>
        <td data-label="Aktion">${d.status === "entwurf" ? `<button type="button" class="btn btn-ghost btn-sm" data-discard="${d.id}" aria-label="Entwurf ${esc(d.title || "ohne Namen")} verwerfen">Verwerfen</button>` : ""}</td></tr>`)
      .join("");
    return `<section class="card" id="starter-drafts"><h2>Weitermachen</h2>
      <p class="muted measure">Offene Entwürfe von dir. Entwürfe ohne Änderung werden nach 30 Tagen gelöscht; angelegte Kunden mit offener Nacharbeit bleiben, bis sie erledigt ist.</p>
      <div class="table-wrap"><table class="data-table is-cards starter-table"><caption class="sr-only">Offene Entwürfe</caption>
        <thead><tr><th scope="col">Entwurf</th><th scope="col">Stand</th><th scope="col">Zuletzt geändert</th><th scope="col"><span class="sr-only">Aktion</span></th></tr></thead>
        <tbody>${rows}</tbody></table></div></section>`;
  }

  // --- Seite ----------------------------------------------------------------------------------------------------------------------------------
  // canCreate=false: kein Recht „Kunden anlegen“ — dann führt auch „Nur Stammdaten anlegen“ ins Leere.
  function headerHtml(withImport, canCreate = true) {
    const customersUrl = canCreate && window.stack && window.stack.url ? window.stack.url("customers") : "";
    return `${pageHeadHtml({ crumbs: [["Kunden", "#/kunden"], "Neuen Kunden einrichten"], title: "Neuen Kunden einrichten", introHtml: `Alles, was du beim Kunden gesammelt hast, an einer Stelle eintragen. Pflicht ist nur der Firmenname — leere Abschnitte werden übersprungen. Erst „Alles anlegen“ schreibt in Kundenstamm, Dokumentation, Tickets und Status; bis dahin speichert sich der Entwurf von selbst.`, actions: `${withImport ? `<button type="button" class="btn btn-ghost" id="starter-import">Aus Excel-Mappe vorbefüllen</button><input type="file" id="starter-file" accept=".xlsx" hidden aria-label="Excel-Mappe wählen">` : ""}
        ${customersUrl ? `<a class="btn btn-ghost" href="${esc(customersUrl)}/#/kunden/neu">Nur Stammdaten anlegen</a>` : ""}`, })}`;
  }

  function lockedPageHtml(caps) {
    const missing = !caps.write ? "„Dokumentation bearbeiten“" : "„Kunden anlegen“ im Kundenstamm";
    const missingKey = !caps.write ? "doku.write" : "customers.anlegen";
    const alt = caps.anlegen ? " Die Stammdaten allein kannst du im Kundenstamm anlegen." : "";
    return `<div class="starter-page">${headerHtml(false, !!caps.anlegen)}<div class="callout callout-warn" role="note" data-permission="${missingKey}"><strong>Der Starter ist für dich gesperrt.</strong>
      Dafür fehlt dir das Recht ${missing}. ${askAdminHtml()}${alt}</div>
      <div class="actions"><a class="btn btn-ghost" href="#/kunden">Zur Kundenliste</a></div></div>`;
  }

  function formHtml() {
    const sections = F()
      .map((s) => `<section class="card" id="starter-sec-${s.key}" data-starter-section>${sectionHtml(s)}</section>`)
      .join("");
    return `<div class="starter-page">${headerHtml(true)}
      ${draftsHtml()}
      <p class="muted" id="starter-saved" role="status" aria-live="polite">${S.id ? `Entwurf geöffnet · ${timeLabel(new Date())}` : "Noch nichts gespeichert — der Entwurf entsteht mit der ersten Eingabe."}</p>
      <div id="starter-import-note" role="status" aria-live="polite"></div>
      <div class="side-nav-layout" id="starter-root">
        ${navHtml()}
        <div class="side-nav-main starter">
          ${sections}
          <section class="card" id="starter-sec-pruefen" data-starter-section><div id="sec-pruefen-body">${pruefenHtml()}</div></section>
        </div>
      </div></div>`;
  }

  function bindListeners() {
    if (listenersBound) return;
    listenersBound = true;
    // Beim Wechsel des Tabs und beim Schließen sofort sichern.
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && S && S.dirty) save(); });
    window.addEventListener("pagehide", () => { if (S && S.dirty) save(); });
  }

  async function renderStarter(draftId, query) {
    bindListeners();
    // Ein ungespeicherter Stand der vorherigen Ansicht geht nicht verloren.
    if (S && S.dirty && !S.locked) await save();
    if (S && S.observer) S.observer.disconnect();
    if (S) { clearTimeout(S.saveTimer); clearTimeout(S.nameTimer); }
    S = null;
    setHeaderPath(["Kunden", "#/kunden"], "Neuen Kunden einrichten");
    view.innerHTML = loadingHtml("Lädt Starter …");
    const [caps, groups, drafts, draft] = await Promise.all([
      api("/api/starter/capabilities"),
      api("/api/customer-groups").then((r) => list(r.groups)).catch(() => []),
      draftId ? Promise.resolve([]) : api("/api/starter/drafts").then((r) => list(r.drafts)),
      draftId ? api(`/api/starter/drafts/${draftId}`) : Promise.resolve(null),
    ]);
    if (!caps.write || !caps.anlegen) {
      view.innerHTML = lockedPageHtml(caps);
      return;
    }
    S = {
      id: draft ? draft.id : null,
      version: draft ? draft.version : 0,
      payload: draft ? obj(draft.payload) : emptyPayload(query),
      secrets: draft ? obj(draft.secrets) : {},
      caps, groups, drafts: draft ? [] : drafts,
      validation: null, errorPaths: new Set(), existing: null,
      netIdx: 0, active: "kunde", dirty: false, locked: false, saving: null, again: false, nameSeq: 0,
    };
    if (draft && draft.status === "nacharbeit") {
      S.locked = true;
      if (draft.result && draft.result.customer) return showResult({ status: draft.status, customer: draft.result.customer, items: list(draft.result.items) });
    }
    completePayload();
    view.innerHTML = formHtml();
    const root = document.getElementById("starter-root");
    wirePasswordInputs(root);
    root.addEventListener("input", onInput);
    root.addEventListener("change", (e) => { onInput(e); onChange(e); });
    root.addEventListener("click", onClick);
    root.addEventListener("paste", onPaste);
    const fileInput = document.getElementById("starter-file");
    if (fileInput) fileInput.addEventListener("change", async () => { const f = fileInput.files[0]; fileInput.value = ""; await importWorkbook(f); });
    const draftsEl = document.getElementById("starter-drafts");
    if (draftsEl) draftsEl.addEventListener("click", async (e) => {
      const discard = e.target.closest("[data-discard]");
      if (!discard) return;
      const yes = await stackDialog.confirm("Der Entwurf wird gelöscht. Im Kundenstamm, in der Dokumentation und in den anderen Apps ist dafür nichts angelegt worden.", { title: "Entwurf verwerfen?", confirmLabel: "Verwerfen" });
      if (!yes) return;
      try {
        await api(`/api/starter/drafts/${discard.dataset.discard}`, { method: "DELETE" });
        route();
      } catch (err) {
        stackDialog.error(err.message);
      }
    });
    observeSections();
    if (str(S.payload.kunde.name)) checkName();
  }

  window.renderStarter = renderStarter;
})();
