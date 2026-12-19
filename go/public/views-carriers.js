// List / detail / create / edit for the five carrier types, parameterised by a small per-type
// config. Links/pixels/sites create via JSON; images/files via a raw upload (file picker).
(function () {
  const g = window.go;
  const esc = g.escapeHtml;
  const W = window.goWidgets;

  // Kopieren-Knopf in der klickbaren .link-row (Kurzlink je Zeile, Design-Runde 2, seit d2-fix
  // Playbook 7a: nur der Titel ist .row-link, die Zeile bleibt per CSS-Ueberlagerung klickbar).
  // stopPropagation ist defensiv, falls das Zeilenmenü (Rechtsklick) denselben Klick spaeter
  // auswertet — anders als vorher (Knopf <button> IN der <a>) noetig ist es nicht mehr, schadet
  // aber nicht; eigens statt des allgemeinen wireCopy() weiter unten (nur nicht-verlinkte Kontexte
  // wie der Erstellen-Dialog).
  function wireRowCopyButtons(root) {
    root.querySelectorAll(".link-row-shorturl .copy-btn").forEach((btn) => {
      if (btn.dataset.wired) return;
      btn.dataset.wired = "1";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        stackCopy(btn, btn.dataset.copy || "", { announce: "Kurzlink kopiert" });
      });
    });
  }

  const CFG = {
    link: { plural: "Links", singular: "Link", nav: "links", api: "links", hasUpload: false },
    pixel: { plural: "Tracking-Pixel", singular: "Pixel", nav: "pixels", api: "pixels", hasUpload: false },
    image: { plural: "Getrackte Bilder", singular: "Bild", nav: "images", api: "images", hasUpload: "image" },
    file: { plural: "Getrackte Dateien", singular: "Datei", nav: "files", api: "files", hasUpload: "file" },
    site: { plural: "Websites", singular: "Website", nav: "sites", api: "sites", hasUpload: false },
  };

  // Zuletzt vom Kundenstamm-Proxy geladene Kunden — merkt sich showCreate() für customerFields(),
  // damit der Text im Combobox-Feld beim Absenden auf { id, number, name } zurückgeführt werden kann.
  let lastCustomers = [];
  function customerLabel(c) {
    return c.number ? `${c.number} – ${c.name}` : c.name;
  }

  // Das Feld „Kunde“ im Anlegen-Formular folgt dem Kundenchip der Kopfzeile (Design-Welle 5, WZ-07): ein Wechsel dort ändert es sofort,
  // ohne Neuladen. Von Hand getippte andere Namen bleiben beim Leeren des Chips stehen. Die Listenfilter (#/links?customer=…)
  // bleiben bewusst Sache der Adresse — ein Chip-Wechsel soll keine Ansicht umbauen.
  let chipLabel = "";
  function customerFieldEl() {
    return document.getElementById("f-customer") || document.getElementById("f-customer-name");
  }
  function followShellCustomer(c) {
    const next = c && c.id ? customerLabel({ number: c.number || "", name: c.name || "" }) : "";
    const field = customerFieldEl();
    if (field) {
      if (next) field.value = next;
      else if (chipLabel && field.value === chipLabel) field.value = "";
    }
    chipLabel = next;
  }
  document.addEventListener("stack:customer", (ev) => followShellCustomer(ev.detail));

  async function loadCampaigns() {
    try {
      return (await g.api("GET", "/api/campaigns")).items || [];
    } catch {
      return [];
    }
  }
  async function loadCustomers() {
    try {
      return (await g.api("GET", "/api/customers")).customers || [];
    } catch {
      return [];
    }
  }

  window.renderCarrierList = async function (type, customerCentralId) {
    const c = CFG[type];
    g.view.innerHTML = `
      ${g.pageHead(c.plural, { active: c.nav, actions: `<button type="button" class="btn btn-primary" id="new-btn" data-shortcut="new" data-perm="go.links">${stackIcon("plus")} Neu</button>` })}
      <div class="card">
        <div class="filter-bar">
          <input type="search" id="q" placeholder="Suchen …" class="filter-input">
          <select id="sort"><option value="recent">Neueste</option><option value="hits">Meiste Treffer</option><option value="name">Name</option></select>
          <label class="check"><input type="checkbox" id="show-archived"> Archiv</label>
          <label class="check"><input type="checkbox" id="show-inactive"${customerCentralId ? " checked disabled" : ""}> Inaktive Kunden</label>
        </div>
        <div id="create-slot"></div>
        <div id="list">${stackText.loadingHtml()}</div>
      </div>`;
    // Serverseitig seitenweise (100 je Abruf); „Weitere laden" hängt die nächste Seite an.
    const PAGE = 100;
    let loaded = [];
    const listUrl = (offset) => {
      const q = document.getElementById("q").value.trim();
      const sort = document.getElementById("sort").value;
      const archived = document.getElementById("show-archived").checked ? "&archived=1" : "";
      const inactive = document.getElementById("show-inactive").checked ? "&inactive=1" : "";
      const cust = customerCentralId ? `&customer_central_id=${encodeURIComponent(customerCentralId)}` : "";
      return `/api/${c.api}?q=${encodeURIComponent(q)}&sort=${sort}${archived}${inactive}${cust}&limit=${PAGE}&offset=${offset}`;
    };
    const renderList = (total) => {
      const listEl = document.getElementById("list");
      if (!loaded.length) {
        listEl.innerHTML = `<p class="muted">Nichts gefunden.</p>`;
        return;
      }
      const more = total > loaded.length
        ? `<div class="list-more"><span class="muted">${g.fmtNum(loaded.length)} von ${g.fmtNum(total)}</span> <button type="button" class="btn btn-ghost" id="load-more">Weitere laden</button></div>`
        : "";
      listEl.innerHTML = loaded.map((it) => rowHtml(type, it)).join("") + more;
      wireRowCopyButtons(listEl);
      const btn = document.getElementById("load-more");
      if (btn) {
        btn.addEventListener("click", async () => {
          btn.disabled = true;
          const page = await g.api("GET", listUrl(loaded.length));
          loaded = loaded.concat(page.items);
          renderList(page.total);
        });
      }
    };
    const reload = async () => {
      const page = await g.api("GET", listUrl(0));
      loaded = page.items;
      renderList(page.total);
    };
    document.getElementById("q").addEventListener("input", debounce(reload, 250));
    document.getElementById("sort").addEventListener("change", reload);
    document.getElementById("show-archived").addEventListener("change", reload);
    document.getElementById("show-inactive").addEventListener("change", reload);
    document.getElementById("new-btn").addEventListener("click", () => showCreate(type, reload));
    await reload();
  };

  // Kunde in der Listenzeile (aktueller Name aus dem Kundenstamm), inaktive mit Wort gekennzeichnet.
  function customerSuffix(it) {
    if (!it.customer_name) return "";
    return ` · ${esc(it.customer_name)}${it.customer_inactive ? " (inaktiv)" : ""}`;
  }

  // Link-Gesundheit (G-6): Zeile unter dem Ziel mit Statuswort, Zeitpunkt und „Jetzt prüfen“.
  const HEALTH_WORDS = { ok: "✓ erreichbar", "eingeschränkt": "~ eingeschränkt", kaputt: "! kaputt", "übersprungen": "– nicht geprüft (internes Ziel)", nicht_pruefbar: "– nicht prüfbar (Testdomain)" };
  function healthLine(it) {
    const word = it.health_status ? HEALTH_WORDS[it.health_status] || it.health_status : "noch nicht geprüft";
    const cls = it.health_status === "kaputt" ? "st-text st-crit" : it.health_status === "ok" ? "st-text st-ok" : "muted";
    const when = it.health_checked_at ? ` · geprüft ${g.formatDate(it.health_checked_at)}` : "";
    const since = it.health_status === "kaputt" && it.health_broken_since ? ` · seit ${g.formatDate(it.health_broken_since)}` : "";
    const detail = it.health_detail ? ` — ${esc(it.health_detail)}` : "";
    return `<p class="health-line" id="health-line">Ziel: <span class="${cls}">${esc(word)}</span>${detail}<span class="muted">${when}${since}</span> <button type="button" class="btn btn-ghost" id="health-btn" data-perm="go.links">Jetzt prüfen</button></p>`;
  }

  // Status-Kürzel der neuen Link-Felder für die Listenzeile (Ausbau 2026-09-24 Paket H) — nie nur
  // über Farbe, deshalb Wort + Zahl statt bloßem Punkt/Icon.
  function linkFlags(it) {
    const flags = [];
    if (it.password_set) flags.push(`<span class="badge">Passwort</span>`);
    if (it.click_limit) flags.push(`<span class="badge">Limit ${g.fmtNum(it.click_limit)}</span>`);
    if (Array.isArray(it.rules) && it.rules.length) flags.push(`<span class="badge">${it.rules.length} Regel${it.rules.length === 1 ? "" : "n"}</span>`);
    if (it.weekly_report) flags.push(`<span class="badge">Wochenbericht</span>`);
    // Link-Gesundheit (G-6): nur Auffälliges in der Liste, immer mit Zeichen und Wort. Testdomains
    // (*.example/.test/.invalid/example.com, RFC 2606) checkUrl() in link-health.js prüft nie und
    // meldet sie nicht als "kaputt" — sonst würden Demo-/Beispiel-Links jede Nacht als Alarm laufen.
    if (it.health_status === "kaputt") flags.push(`<span class="badge st-crit">! Ziel kaputt</span>`);
    else if (it.health_status === "eingeschränkt") flags.push(`<span class="badge">Ziel eingeschränkt</span>`);
    else if (it.health_status === "nicht_pruefbar") flags.push(`<span class="badge">– nicht prüfbar</span>`);
    return flags.join(" ");
  }

  function rowHtml(type, it) {
    const title = type === "link" ? esc(it.short_code) + (it.title ? " · " + esc(it.title) : "") : esc(it.name);
    const base = type === "link" ? esc(it.target_url) : type === "site" ? esc(it.domain || "—") : `erstellt ${g.formatDate(it.created_at)}`;
    const sub = base + customerSuffix(it);
    // Archiviertes trägt das Wort in der Zeile (die Liste „Archiv“ zeigt es sonst wie ein aktives Element).
    const flags = [it.archived_at ? `<span class="badge">– Archiviert</span>` : "", type === "link" ? linkFlags(it) : ""].filter(Boolean).join(" ");
    // Kurzlink je Zeile sichtbar + Kopieren-Knopf (vorher nur im Erstellen-/Detail-Dialog zu sehen,
    // in der Liste musste man dafuer erst in die Zeile klicken). Der Kopieren-Knopf liegt IN der
    // Zeilenflaeche (.row-link-Regel in tokens.css hebt Buttons/Inputs dafuer per z-index heraus,
    // siehe "Listenzeilen: Klicken" im Playbook), Klick auf den Knopf oeffnet die Zeile also nicht.
    const shortLink = type === "link" && it.short_url
      ? `<div class="link-row-shorturl"><span class="mono muted">${esc(it.short_url)}</span><button type="button" class="btn-icon copy-btn" data-copy="${esc(it.short_url)}" title="Kurzlink kopieren" aria-label="Kurzlink kopieren">${stackIcon("copy")}</button></div>`
      : "";
    // Playbook 7a: .row-link nur am Titel statt der ganzen Zeile als <a> — der Kopieren-Knopf lag
    // vorher als <button> IN dieser <a> (ungueltiges HTML, kaputte Fokusreihenfolge). Die Flaeche
    // bleibt trotzdem klickbar (go/public/styles.css: .link-row:has(.row-link)::after).
    return `<div class="link-row" data-row-menu=""><div class="link-row-main"><div class="link-row-code${type === "link" ? "" : " is-text"}"><a class="row-link" href="#/${type}/${it.id}">${title}</a></div>${shortLink}<div class="muted link-row-target">${sub}</div>${flags ? `<div class="link-row-flags">${flags}</div>` : ""}</div><div class="link-row-stats"><span>${g.fmtNum(it.hit_count)} Treffer</span><span class="muted">${g.fmtNum(it.unique_count)} eindeutig</span></div></div>`;
  }

  // Eine Weiterleitungsregel-Zeile (device/country → eigene Ziel-URL). `country` in Grossbuchstaben
  // angezeigt, aber nicht erzwungen — der Server hebt beim Speichern selbst an.
  function ruleRowHtml(rule) {
    rule = rule || {};
    const devices = ["", "mobile", "desktop", "ios", "android"];
    const labels = { "": "— jedes Gerät —", mobile: "Mobil", desktop: "Desktop", ios: "iOS", android: "Android" };
    const deviceOpts = devices.map((d) => `<option value="${d}" ${rule.device === d ? "selected" : ""}>${labels[d]}</option>`).join("");
    return `<div class="rule-row">
      <select class="rule-device">${deviceOpts}</select>
      <input type="text" class="rule-country" maxlength="2" placeholder="Land (DE)" value="${esc(rule.country || "")}">
      <input type="url" class="rule-target" placeholder="https://… Ziel für diese Regel" value="${esc(rule.target_url || "")}">
      <button type="button" class="btn-icon rule-remove" aria-label="Regel entfernen">${stackIcon("close")}</button>
    </div>`;
  }
  function renderRules(container, rules) {
    container.innerHTML = (rules && rules.length ? rules : []).map(ruleRowHtml).join("");
  }
  // Ein Klick-Handler je Container statt je Knopf: neue Zeilen (Regel hinzufügen) brauchen dann
  // keine erneute Verdrahtung.
  function wireRuleContainer(container) {
    container.addEventListener("click", (e) => {
      const btn = e.target.closest(".rule-remove");
      if (btn) btn.closest(".rule-row").remove();
    });
  }
  function collectRules(container) {
    return [...container.querySelectorAll(".rule-row")]
      .map((row) => ({
        device: row.querySelector(".rule-device").value || null,
        country: row.querySelector(".rule-country").value.trim() || null,
        target_url: row.querySelector(".rule-target").value.trim(),
      }))
      .filter((r) => (r.device || r.country) && r.target_url);
  }

  // Auge-Aufdecken + Kopieren für Passwortfelder in einem Formular verdrahten. Eigenes Attribut
  // `data-copy-target` (statt `data-copy`), damit es nicht mit wireCopy()/.copy-btn kollidiert,
  // das `data-copy` als den zu kopierenden TEXT selbst verwendet (Snippet-Blöcke), nicht als ID.
  function wireSecretFields(root) {
    // Aufdecken mit aria-pressed und automatischem Wieder-Maskieren (stackReveal), Kopieren mit Rückmeldung (stackCopy).
    root.querySelectorAll("[data-reveal]").forEach((btn) => {
      const input = document.getElementById(btn.dataset.reveal);
      if (input) stackReveal(btn, input);
    });
    root.querySelectorAll("[data-copy-target]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.copyTarget);
        if (input) stackCopy(btn, input.value, { announce: "Passwort kopiert" });
      })
    );
  }

  function passwordFieldHtml(id, placeholder) {
    return `<div class="input-with-actions">
      <input type="password" id="${id}" autocomplete="new-password" placeholder="${esc(placeholder)}">
      <button type="button" class="btn-icon" data-reveal="${id}" aria-label="Passwort anzeigen" aria-pressed="false">${stackIcon("eye")}</button>
      <button type="button" class="btn-icon" data-copy-target="${id}" aria-label="Passwort kopieren">${stackIcon("copy")}</button>
    </div>`;
  }

  async function showCreate(type, reload) {
    const c = CFG[type];
    const slot = document.getElementById("create-slot");
    const [campaigns, customers] = await Promise.all([loadCampaigns(), loadCustomers()]);
    lastCustomers = customers;
    const campOpts = `<option value="">— keine —</option>` + campaigns.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
    // Combobox mit Suche (Auftrag Variante B): natives <input list> + <datalist> statt <select> —
    // filterbar per Tastatur, erlaubt trotzdem Freitext, wenn der gewünschte Kunde nicht (mehr)
    // in der Liste steht. Ohne erreichbaren Kundenstamm bleibt es beim reinen Freitextfeld.
    const custField = customers.length
      ? `<div class="field"><label for="f-customer">Kunde</label><input type="text" id="f-customer" list="f-customer-list" placeholder="Kunde suchen …" autocomplete="off">
         <datalist id="f-customer-list">${customers.map((x) => `<option value="${esc(customerLabel(x))}">`).join("")}</datalist></div>`
      : `<div class="field"><label for="f-customer-name">Kunde (Freitext)</label><input type="text" id="f-customer-name"></div>`;
    const fld = (id, label, control) => `<div class="field"><label for="${id}">${label}</label>${control}</div>`;
    let fields = "";
    if (type === "link") {
      fields = `
        <div class="field is-full"><label for="f-target">Ziel-URL</label><input type="url" id="f-target" placeholder="https://…"></div>
        ${fld("f-title", "Titel (optional)", `<input type="text" id="f-title">`)}
        ${fld("f-code", "Eigener Code (optional)", `<input type="text" id="f-code">`)}
        ${fld("f-capture", "Modus", `<select id="f-capture"><option value="redirect">Sofort-Weiterleitung</option><option value="beacon">Zwischenseite (mehr Client-Daten)</option><option value="gps">Mit Standort-Abfrage</option></select>`)}
        ${fld("f-expires", "Läuft ab am (optional)", `<input type="datetime-local" id="f-expires">`)}
        ${fld("f-click-limit", "Klick-Limit (optional)", `<input type="number" id="f-click-limit" min="1" step="1" placeholder="unbegrenzt">`)}
        <details class="fold"><summary>UTM-Parameter</summary>
<div class="fold-body">
          <div class="field-row">
            ${fld("f-utm-source", "Source", `<input type="text" id="f-utm-source">`)}
            ${fld("f-utm-medium", "Medium", `<input type="text" id="f-utm-medium">`)}
            ${fld("f-utm-campaign", "Campaign", `<input type="text" id="f-utm-campaign">`)}
          </div></div>
        </details>
        <details class="fold"><summary>Passwortschutz (optional)</summary>
<div class="fold-body">
          ${fld("f-password", "Passwort", passwordFieldHtml("f-password", "ohne Eingabe kein Passwortschutz"))}</div>
        </details>
        <details class="fold"><summary>Vorschau für Crawler/Messenger (OG-Tags, optional)</summary>
<div class="fold-body">
          <div class="field-row">
            ${fld("f-og-title", "Vorschautitel", `<input type="text" id="f-og-title" maxlength="200">`)}
            ${fld("f-og-desc", "Beschreibung", `<input type="text" id="f-og-desc" maxlength="500">`)}
            ${fld("f-og-image", "Bild-URL", `<input type="url" id="f-og-image" placeholder="https://…">`)}
          </div></div>
        </details>
        <details class="fold"><summary>Weiterleitung nach Gerät/Land (optional)</summary>
<div class="fold-body">
          <p class="muted text-sm">Erste passende Regel gewinnt, sonst gilt die Ziel-URL oben.</p>
          <div id="f-rules"></div>
          <button type="button" class="btn btn-ghost" id="f-rules-add">${stackIcon("plus")} Regel</button></div>
        </details>
        <label class="check"><input type="checkbox" id="f-weekly"> Wöchentlicher Bericht per Mail</label>`;
    } else if (type === "pixel") {
      fields = fld("f-name", "Name", `<input type="text" id="f-name" placeholder="z.B. Newsletter September">`);
    } else if (type === "site") {
      fields = fld("f-name", "Name", `<input type="text" id="f-name">`) + fld("f-domain", "Domain (optional)", `<input type="text" id="f-domain" placeholder="kunde.de">`);
    } else if (c.hasUpload) {
      fields = fld("f-name", "Name", `<input type="text" id="f-name">`) + fld("f-file", `${type === "image" ? "Bild" : "Datei"} auswählen`, `<input type="file" id="f-file"${type === "image" ? ' accept="image/png,image/jpeg,image/gif,image/webp"' : ""}>`);
    }
    // Felder im Raster nebeneinander (tokens.css .form-grid, 2026-09-29) statt einer langen Spalte.
    slot.innerHTML = `<div class="form-grid create-form">${fields}
      ${fld("f-campaign", `Kampagne <span class="muted">(optional)</span>`, `<select id="f-campaign">${campOpts}</select>`)}
      ${custField}
      <p class="form-error field-error" id="create-result" hidden></p>
      <div class="create-actions"><button type="button" class="btn btn-ghost" id="cancel">Abbrechen</button><button type="button" class="btn btn-primary" id="save">Erstellen</button></div></div>`;
    document.getElementById("cancel").addEventListener("click", () => (slot.innerHTML = ""));
    document.getElementById("save").addEventListener("click", () => submitCreate(type, reload, slot));
    // Kunde aus der Kopfzeile vorbelegen (das Formular entsteht erst jetzt, der Chip stand schon).
    if (window.stackShell && window.stackShell.customer) followShellCustomer(window.stackShell.customer);
    if (type === "link") {
      wireSecretFields(slot);
      const rulesEl = document.getElementById("f-rules");
      wireRuleContainer(rulesEl);
      document.getElementById("f-rules-add").addEventListener("click", () => rulesEl.insertAdjacentHTML("beforeend", ruleRowHtml({})));
    }
  }

  function customerFields() {
    const sel = document.getElementById("f-customer");
    if (sel) {
      const val = sel.value.trim();
      const match = lastCustomers.find((x) => customerLabel(x) === val || x.name === val);
      if (match) return { customer_central_id: match.id, customer_name: match.name };
      // Kein Treffer in der Liste: bleibt Freitext (z. B. wenn der Kundenstamm gerade neu geladen
      // wurde oder der gesuchte Kunde noch fehlt) — central_id bleibt in dem Fall leer.
      return { customer_name: val || null };
    }
    const txt = document.getElementById("f-customer-name");
    return { customer_name: txt ? txt.value.trim() : null };
  }

  async function submitCreate(type, reload, slot) {
    const c = CFG[type];
    const btn = document.getElementById("save");
    btn.disabled = true;
    stackDialog.clearFieldError(slot);
    try {
      const campaign_id = document.getElementById("f-campaign").value || null;
      const cust = customerFields();
      let created;
      if (c.hasUpload) {
        const fileEl = document.getElementById("f-file");
        const file = fileEl.files[0];
        if (!file) throw new Error("Bitte eine Datei auswählen.");
        const name = document.getElementById("f-name").value.trim() || file.name;
        const qs = new URLSearchParams({ name, filename: file.name });
        if (campaign_id) qs.set("campaign_id", campaign_id);
        if (cust.customer_central_id) qs.set("customer_central_id", cust.customer_central_id);
        if (cust.customer_name) qs.set("customer_name", cust.customer_name);
        let res;
        try {
          res = await fetch(`/api/${c.api}?${qs}`, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Type": file.type || "" }, body: file });
        } catch (err) {
          throw new Error(friendlyFetchError(err));
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw friendlyFetchError.httpError(res, data);
        created = data.item;
      } else {
        const body = { campaign_id, ...cust };
        if (type === "link") {
          Object.assign(body, {
            target_url: val("f-target"), title: val("f-title"), custom_code: val("f-code"), capture_mode: val("f-capture"),
            utm_source: val("f-utm-source"), utm_medium: val("f-utm-medium"), utm_campaign: val("f-utm-campaign"),
            expires_at: val("f-expires") ? new Date(val("f-expires")).toISOString() : null,
            click_limit: val("f-click-limit") || null,
            password: val("f-password"),
            og_title: val("f-og-title"), og_description: val("f-og-desc"), og_image_url: val("f-og-image"),
            rules: collectRules(document.getElementById("f-rules")),
            weekly_report: document.getElementById("f-weekly").checked,
          });
        } else if (type === "pixel") body.name = val("f-name");
        else if (type === "site") {
          body.name = val("f-name");
          body.domain = val("f-domain");
        }
        created = (await g.api("POST", `/api/${c.api}`, body)).item;
      }
      slot.innerHTML = `<div class="create-success"><p class="muted">${c.singular} erstellt.</p>${snippetBlock(type, created)}</div>`;
      wireCopy(slot);
      reload();
    } catch (e) {
      stackDialog.fieldError(slot, friendlyFetchError(e));
    } finally {
      btn.disabled = false;
    }
  }

  function val(id) {
    const el = document.getElementById(id);
    return el ? el.value.trim() : "";
  }
  function debounce(fn, ms) {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  }

  function snippetBlock(type, it) {
    if (type === "link") return copyRow(it.short_url);
    if (type === "pixel") return codeCopy(`<img src="${it.pixel_url}" width="1" height="1" alt="" style="display:none">`);
    if (type === "image") return codeCopy(`<img src="${it.image_url}" alt="">`);
    if (type === "file") return copyRow(it.file_url);
    if (type === "site") return codeCopy(it.snippet);
    return "";
  }
  function copyRow(url) {
    return `<div class="link-copy-row"><input type="text" readonly value="${esc(url)}"><button type="button" class="btn btn-ghost copy-btn" data-copy="${esc(url)}">Kopieren</button></div>`;
  }
  function codeCopy(code) {
    return `<pre class="code-block">${esc(code)}</pre><button type="button" class="btn btn-ghost copy-btn" data-copy="${esc(code)}">Snippet kopieren</button>`;
  }
  function wireCopy(root) {
    root.querySelectorAll(".copy-btn").forEach((b) => b.addEventListener("click", () => stackCopy(b, b.dataset.copy || "")));
  }

  window.renderCarrierDetail = async function (type, id) {
    const c = CFG[type];
    g.view.innerHTML = `${g.pageHead(c.singular, { active: c.nav, crumb: `<a href="#/${c.nav}">${c.plural}</a>` })}<div class="card"><a href="#/${c.nav}" class="btn btn-ghost back-link">← ${c.plural}</a><div id="detail">${stackText.loadingHtml()}</div></div>`;
    let item;
    try {
      item = (await g.api("GET", `/api/${c.api}/${id}`)).item;
    } catch {
      document.getElementById("detail").innerHTML = `<p class="muted">Nicht gefunden.</p>`;
      return;
    }
    const head = type === "link" ? esc(item.title || item.short_code) : esc(item.name);
    g.setDocTitle(type === "link" ? item.title || item.short_code : item.name);
    const rangeId = "range-slot";
    document.getElementById("detail").innerHTML = `
      <h2>${head}</h2>
      ${snippetBlock(type, item)}
      ${type === "link" ? `<p class="muted target-line">→ ${esc(item.target_url)} <span class="badge badge-mode">${esc(item.capture_mode)}</span></p>` : ""}
      ${type === "link" && linkFlags(item) ? `<p class="link-detail-flags">${linkFlags(item)}</p>` : ""}
      ${type === "link" ? healthLine(item) : ""}
      ${type === "link" ? `<h3>QR-Code</h3><img src="/api/links/${item.id}/qr.png" alt="QR" class="qr-image"><a class="btn btn-ghost" href="/api/links/${item.id}/qr.png" download="${esc(item.short_code)}-qr.png">QR herunterladen</a>` : ""}
      <div id="${rangeId}"></div>
      <div id="stats-body">${stackText.loadingHtml()}</div>
      <h3>Treffer</h3><div id="hits-body"></div>
      <div class="danger-zone">
        ${type === "link" ? `<button type="button" class="btn btn-ghost" id="edit-btn" data-perm="go.links">Bearbeiten</button>` : ""}
        <button type="button" class="btn btn-ghost" id="archive-btn" data-perm="go.links">${item.archived_at ? "Wiederherstellen" : "Archivieren"}</button>
        <button type="button" class="btn btn-danger" id="delete-btn" data-perm="go.links">Löschen</button>
      </div>`;
    wireCopy(document.getElementById("detail"));
    const rangeSlot = document.getElementById(rangeId);
    rangeSlot.innerHTML = W.rangePicker();
    const loadStats = async () => {
      const s = await g.api("GET", `/api/stats/carrier/${type}/${id}?${g.rangeQuery()}`);
      document.getElementById("stats-body").innerHTML = W.statsWidgets(s);
      await loadHits(1);
    };
    const loadHits = async (page) => {
      const data = await g.api("GET", `/api/hits?carrier_type=${type}&carrier_id=${id}&${g.rangeQuery()}&page=${page}`);
      const hb = document.getElementById("hits-body");
      hb.innerHTML = W.hitsTable(data);
      W.wireHitRows(hb);
      const csv = hb.querySelector("#csv-btn");
      if (csv) csv.addEventListener("click", (e) => {
        e.preventDefault();
        window.location.href = `/api/hits.csv?carrier_type=${type}&carrier_id=${id}&${g.rangeQuery()}`;
      });
      hb.querySelectorAll(".page-btn").forEach((b) => b.addEventListener("click", () => loadHits(Number(b.dataset.page))));
    };
    W.wireRangePicker(rangeSlot, loadStats);
    await loadStats();

    if (type === "link") document.getElementById("edit-btn").addEventListener("click", () => editLink(item, () => window.renderCarrierDetail(type, id)));
    const healthBtn = document.getElementById("health-btn");
    if (healthBtn) healthBtn.addEventListener("click", async () => {
      healthBtn.disabled = true;
      try {
        const out = await g.api("POST", `/api/links/${id}/health-check`);
        g.announce(`Ziel geprüft: ${HEALTH_WORDS[out.item.health_status] || out.item.health_status}`);
        window.renderCarrierDetail(type, id);
      } catch (e) {
        healthBtn.disabled = false;
        stackDialog.error(e.message);
      }
    });
    document.getElementById("archive-btn").addEventListener("click", async () => {
      // Archivieren wirkt sofort: der Kurzlink liefert dann 404. Wiederherstellen ist harmlos, ohne Rückfrage.
      if (!item.archived_at && !(await stackDialog.confirm(
        `${c.singular} archivieren? Der Kurzlink ist sofort nicht mehr erreichbar (Fehler 404), bis du ihn wiederherstellst. Die erfassten Treffer bleiben erhalten.`,
        { title: "Archivieren", confirmLabel: "Archivieren" }
      ))) return;
      try {
        await g.api("POST", `/api/${c.api}/${id}/${item.archived_at ? "restore" : "archive"}`);
      } catch (e) {
        stackDialog.error(e.message);
        return;
      }
      window.renderCarrierDetail(type, id);
    });
    document.getElementById("delete-btn").addEventListener("click", async () => {
      if (!await stackDialog.confirm(`${c.singular} endgültig löschen? Alle erfassten Treffer dazu werden mit gelöscht.`)) return;
      await g.api("DELETE", `/api/${c.api}/${id}`);
      window.location.hash = `#/${c.nav}`;
    });
  };

  async function editLink(item, done) {
    const campaigns = await loadCampaigns();
    const rules = Array.isArray(item.rules) ? item.rules : [];
    // Zentraler Dialog (.overlay/.dialog-card, 2026-09-29) statt der eigenen .edit-overlay-Kopie:
    // breit und im Raster (tokens.css .form-grid), Felder nebeneinander statt einer langen Spalte.
    const dlg = stackDialog.open(`
      <h2>Link bearbeiten</h2>
      <form class="form-grid" id="e-form" novalidate>
      <div class="field is-full"><label for="e-target">Ziel-URL</label><input type="url" id="e-target" value="${esc(item.target_url)}"></div>
      <div class="field"><label for="e-code">Code</label><input type="text" id="e-code" value="${esc(item.short_code)}"></div>
      <div class="field"><label for="e-title">Titel</label><input type="text" id="e-title" value="${esc(item.title || "")}"></div>
      <div class="field"><label for="e-capture">Modus</label><select id="e-capture">${["redirect", "beacon", "gps"].map((m) => `<option value="${m}" ${item.capture_mode === m ? "selected" : ""}>${m}</option>`).join("")}</select></div>
      <div class="field"><label for="e-campaign">Kampagne</label><select id="e-campaign"><option value="">— keine —</option>${campaigns.map((x) => `<option value="${x.id}" ${item.campaign_id === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></div>
      <div class="field"><label for="e-utm-source">UTM Source</label><input type="text" id="e-utm-source" value="${esc(item.utm_source || "")}"></div>
      <div class="field"><label for="e-expires">Läuft ab am</label><input type="datetime-local" id="e-expires" value="${item.expires_at ? esc(item.expires_at.slice(0, 16)) : ""}"></div>
      <div class="field"><label for="e-click-limit">Klick-Limit</label><input type="number" id="e-click-limit" min="1" step="1" value="${item.click_limit || ""}" placeholder="unbegrenzt"></div>
      <details class="fold"${item.password_set ? " open" : ""}><summary>Passwortschutz</summary>
<div class="fold-body">
        <div class="field"><label for="e-password">${item.password_set ? "Neues Passwort" : "Passwort"}</label>
        ${passwordFieldHtml("e-password", item.password_set ? "gespeichert — leer lassen = unverändert" : "ohne Eingabe kein Passwortschutz")}</div>
        ${item.password_set ? `<label class="check"><input type="checkbox" id="e-password-clear"> Passwortschutz entfernen</label>` : ""}</div>
      </details>
      <details class="fold"${item.og_title || item.og_description || item.og_image_url ? " open" : ""}><summary>Vorschau für Crawler/Messenger (OG-Tags)</summary>
<div class="fold-body">
        <div class="field-row">
          <div class="field"><label for="e-og-title">Vorschautitel</label><input type="text" id="e-og-title" maxlength="200" value="${esc(item.og_title || "")}"></div>
          <div class="field"><label for="e-og-desc">Beschreibung</label><input type="text" id="e-og-desc" maxlength="500" value="${esc(item.og_description || "")}"></div>
          <div class="field"><label for="e-og-image">Bild-URL</label><input type="url" id="e-og-image" value="${esc(item.og_image_url || "")}"></div>
        </div></div>
      </details>
      <details class="fold"${rules.length ? " open" : ""}><summary>Weiterleitung nach Gerät/Land</summary>
<div class="fold-body">
        <p class="muted text-sm">Erste passende Regel gewinnt, sonst gilt die Ziel-URL oben.</p>
        <div id="e-rules"></div>
        <button type="button" class="btn btn-ghost" id="e-rules-add">${stackIcon("plus")} Regel</button></div>
      </details>
      <label class="check"><input type="checkbox" id="e-weekly"${item.weekly_report ? " checked" : ""}> Wöchentlicher Bericht per Mail</label>
      <div class="actions"><button type="button" class="btn btn-ghost" id="e-cancel">Abbrechen</button><button type="submit" class="btn btn-primary" id="e-save">Speichern</button></div>
      </form>`, { wide: true });
    const closeEdit = () => dlg.close();
    wireSecretFields(dlg);
    const rulesEl = document.getElementById("e-rules");
    renderRules(rulesEl, rules);
    wireRuleContainer(rulesEl);
    document.getElementById("e-rules-add").addEventListener("click", () => rulesEl.insertAdjacentHTML("beforeend", ruleRowHtml({})));
    document.getElementById("e-cancel").addEventListener("click", closeEdit);
    document.getElementById("e-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      stackDialog.clearFieldError(dlg);
      try {
        const clearPw = document.getElementById("e-password-clear");
        const pwVal = val("e-password");
        const patch = {
          short_code: val("e-code"), target_url: val("e-target"), title: val("e-title"),
          capture_mode: val("e-capture"), campaign_id: document.getElementById("e-campaign").value || null, utm_source: val("e-utm-source"),
          expires_at: val("e-expires") ? new Date(val("e-expires")).toISOString() : null,
          click_limit: val("e-click-limit") || null,
          og_title: val("e-og-title"), og_description: val("e-og-desc"), og_image_url: val("e-og-image"),
          rules: collectRules(rulesEl),
          weekly_report: document.getElementById("e-weekly").checked,
        };
        // Passwort nur mitschicken, wenn es geändert werden soll — leer lassen heißt unverändert,
        // ausser die Checkbox "entfernen" ist gesetzt (dann bewusst ein leerer String).
        if (clearPw && clearPw.checked) patch.password = "";
        else if (pwVal) patch.password = pwVal;
        await g.api("PATCH", `/api/links/${item.id}`, patch);
        closeEdit();
        done();
      } catch (e) {
        stackDialog.fieldError(dlg, friendlyFetchError(e));
      }
    });
  }
})();
